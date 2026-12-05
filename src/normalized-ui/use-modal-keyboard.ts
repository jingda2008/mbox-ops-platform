import { useLayoutEffect, useRef, type RefObject } from 'react'

const activeDialogs: HTMLElement[] = []
const tabbable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]:not([tabindex="-1"])'

export function useModalKeyboard<T extends HTMLElement>(
  dialog: RefObject<T | null>,
  dismiss: () => void,
  enabled = true,
  initial?: RefObject<HTMLElement | null>,
) {
  const latestDismiss = useRef(dismiss)
  latestDismiss.current = dismiss
  useLayoutEffect(() => {
    const panel = dialog.current
    if (!enabled || !panel) return
    const previous = document.activeElement
    const controls = () => Array.from(panel.querySelectorAll<HTMLElement>(tabbable))
      .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0)
    activeDialogs.push(panel)
    ;(initial?.current ?? controls()[0] ?? panel).focus({preventScroll:true})
    const navigate = (event: KeyboardEvent) => {
      if (activeDialogs[activeDialogs.length - 1] !== panel) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        latestDismiss.current()
      } else if (event.key === 'Tab') {
        const options = controls()
        const active = document.activeElement
        const boundary = event.shiftKey ? options[0] : options.at(-1)
        if (!options.length || !panel.contains(active) || active === panel || active === boundary) {
          event.preventDefault()
          ;((event.shiftKey ? options.at(-1) : options[0]) ?? panel).focus()
        }
      }
    }
    const advance = (event: FocusEvent) => {
      if (activeDialogs[activeDialogs.length - 1] === panel && event.target instanceof Node && !panel.contains(event.target)) {
        ;(controls()[0] ?? panel).focus({preventScroll:true})
      }
    }
    document.addEventListener('keydown', navigate, true)
    document.addEventListener('focusin', advance)
    return () => {
      document.removeEventListener('keydown', navigate, true)
      document.removeEventListener('focusin', advance)
      const index = activeDialogs.lastIndexOf(panel)
      if (index !== -1) activeDialogs.splice(index, 1)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true})
    }
  }, [dialog, enabled, initial])
}
