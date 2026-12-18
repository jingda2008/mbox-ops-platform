import {beijingDateTimeIso} from './membership-workflow'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import './confirmation-dialog.css'
import {useModalKeyboard} from './use-modal-keyboard'

export type ConfirmationTone = 'default' | 'danger'

export type ConfirmationRequest = Readonly<{
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: ConfirmationTone
}>

export type InputPromptRequest = Readonly<{
  title: string
  description: string
  label?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
  multiline?: boolean
  inputType?: 'text' | 'datetime-local' | 'password'
}>

type PendingConfirmation = Readonly<{
  request: ConfirmationRequest
  resolve: (confirmed: boolean) => void
}>

type ConfirmationContextValue = Readonly<{
  confirmAction: (request: ConfirmationRequest) => Promise<boolean>
  promptAction: (request: InputPromptRequest) => Promise<string | null>
}>

const ConfirmationContext = createContext<ConfirmationContextValue | null>(null)

function normalizeRequest(request: ConfirmationRequest): ConfirmationRequest {
  return {
    title: request.title.trim() || '请确认操作',
    description: request.description.trim(),
    confirmLabel: request.confirmLabel?.trim() || '确认',
    cancelLabel: request.cancelLabel?.trim() || '返回',
    tone: request.tone === 'danger' ? 'danger' : 'default',
  }
}

function normalizeInputPrompt(request: InputPromptRequest): InputPromptRequest {
  return {
    title: request.title.trim() || '请填写信息',
    description: request.description.trim(),
    label: request.label?.trim() || '填写内容',
    defaultValue: request.defaultValue ?? '',
    confirmLabel: request.confirmLabel?.trim() || '继续',
    cancelLabel: request.cancelLabel?.trim() || '返回',
    multiline: request.multiline !== false,
    inputType: request.inputType ?? 'text',
  }
}

function ConfirmationDialog({
  pending,
  onResolve,
}: Readonly<{
  pending: PendingConfirmation | null
  onResolve: (confirmed: boolean) => void
}>) {
  const titleId = useId()
  const descriptionId = useId()
  const cancelButton = useRef<HTMLButtonElement | null>(null)

  const panel=useRef<HTMLElement>(null)
  useModalKeyboard(panel,()=>onResolve(false),pending!==null,cancelButton)

  if (pending === null) return null
  const request = pending.request
  return (
    <div className="normalized-confirmation-mask" role="presentation" onMouseDown={() => onResolve(false)}>
      <section
        className="normalized-confirmation-dialog"
        ref={panel} tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <strong id={titleId}>{request.title}</strong>
        </header>
        <p id={descriptionId}>{request.description}</p>
        <footer>
          <button ref={cancelButton} type="button" className="normalized-confirmation-cancel" onClick={() => onResolve(false)}>
            {request.cancelLabel}
          </button>
          <button type="button" className={request.tone === 'danger' ? 'normalized-confirmation-danger' : 'normalized-confirmation-primary'} onClick={() => onResolve(true)}>
            {request.confirmLabel}
          </button>
        </footer>
      </section>
    </div>
  )
}

function InputPromptDialog({
  pending,
  onResolve,
}: Readonly<{
  pending: Readonly<{ request: InputPromptRequest; resolve: (value: string | null) => void }> | null
  onResolve: (value: string | null) => void
}>) {
  const titleId = useId()
  const descriptionId = useId()
  const inputId = useId()
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const [value, setValue] = useState('')

  useEffect(() => {
    if (pending === null) return
    setValue(pending.request.defaultValue ?? '')
    window.setTimeout(() => input.current?.focus(), 0)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onResolve(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onResolve, pending])

  if (pending === null) return null
  const request = pending.request
  return (
    <div className="normalized-confirmation-mask" role="presentation" onMouseDown={() => onResolve(null)}>
      <section
        className={request.inputType==='password'?'normalized-confirmation-dialog normalized-input-dialog normalized-password-dialog':'normalized-confirmation-dialog normalized-input-dialog'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={request.description ? descriptionId : undefined}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header><strong id={titleId}>{request.title}</strong></header>
        {request.description && <p id={descriptionId}>{request.description}</p>}
        <label htmlFor={inputId}>
          <span>{request.label}</span>
          {request.inputType==='password'
            ? <input type="password" inputMode="numeric" autoComplete="off" required pattern="[0-9]{7}" maxLength={7}
                id={inputId} ref={node=>{input.current=node}} />
            : request.multiline
            ? <textarea id={inputId} ref={(node) => { input.current = node }} value={value} onChange={(event) => setValue(event.target.value)} />
            : <input type={request.inputType??'text'} id={inputId} ref={(node) => { input.current = node }} value={value} onChange={(event) => {event.target.setCustomValidity('');setValue(event.target.value)}} />}
        </label>
        <footer>
          <button type="button" className="normalized-confirmation-cancel" onClick={() => onResolve(null)}>{request.cancelLabel}</button>
          <button type="button" className="normalized-confirmation-primary" onClick={() => {
            if(request.inputType==='password'){
              if(!input.current?.reportValidity())return
              const password=input.current.value
              input.current.value=''
              onResolve(password)
              return
            }
            if(request.inputType==='datetime-local'&&value){try{onResolve(beijingDateTimeIso(value))}catch(error){input.current?.setCustomValidity(error instanceof Error?error.message:'日期无效');input.current?.reportValidity()}}else onResolve(value)}}>{request.confirmLabel}</button>
        </footer>
      </section>
    </div>
  )
}

export function ConfirmationDialogProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null)
  const [pendingPrompt, setPendingPrompt] = useState<Readonly<{ request: InputPromptRequest; resolve: (value: string | null) => void }> | null>(null)

  const resolve = useCallback((confirmed: boolean) => {
    setPending((current) => {
      current?.resolve(confirmed)
      return null
    })
  }, [])

  const confirmAction = useCallback((request: ConfirmationRequest) => new Promise<boolean>((resolveRequest) => {
    setPending({ request: normalizeRequest(request), resolve: resolveRequest })
  }), [])

  const resolvePrompt = useCallback((value: string | null) => {
    setPendingPrompt((current) => {
      current?.resolve(value)
      return null
    })
  }, [])

  const promptAction = useCallback((request: InputPromptRequest) => new Promise<string | null>((resolveRequest) => {
    setPendingPrompt({ request: normalizeInputPrompt(request), resolve: resolveRequest })
  }), [])

  const value = useMemo(() => ({ confirmAction, promptAction }), [confirmAction, promptAction])
  return (
    <ConfirmationContext.Provider value={value}>
      {children}
      <ConfirmationDialog pending={pending} onResolve={resolve} />
      <InputPromptDialog pending={pendingPrompt} onResolve={resolvePrompt} />
    </ConfirmationContext.Provider>
  )
}

export function useConfirmationDialog() {
  const value = useContext(ConfirmationContext)
  if (value === null) {
    throw new Error('useConfirmationDialog 必须在 ConfirmationDialogProvider 内使用')
  }
  return value
}
