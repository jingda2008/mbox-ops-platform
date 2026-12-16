import { useTaskSectionVisible } from './TaskSections'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Gift, Download, RefreshCw } from 'lucide-react'
import type { NormalizedApiClient, StaffAuthView } from '../normalized-api'
import {
  defaultScanPoints,
  roundState,
  scanPointsRoles,
  scanPointsSettings,
  type ScanPointsAdmin,
  type ScanPointsChange,
  type ScanPointsCommand,
  type ScanPointsRound,
} from '../shared/scan-points'
import { DurableStaffCommand } from './durable-staff-command'
import { useConfirmationDialog } from './ConfirmationDialog'
import { beijingDateTimeIso } from './membership-workflow'
import { beijingDisplayTime as display } from './beijing-display-time'
import './scan-points.css'

const path = '/api/staff/channel/scan-points'
const labels = { off: '已关闭', scheduled: '待开始', ended: '已结束', full: '已领完', open: '领取中' }
const number = (n: number) => n.toLocaleString('zh-CN')
type Settings = Omit<ScanPointsRound, 'claimed' | 'issued' | 'revision' | 'roundNo' | 'id'>
function validity(s: Settings) {
  return s.expiresAt ? '统一至 ' + display(s.expiresAt) : `领取后 ${s.validDays} 天有效`
}
function exposure(s: Settings, r?: ScanPointsRound | null) {
  return (r?.issued ?? 0) + Math.max(0, s.claimLimit - (r?.claimed ?? 0)) * s.points
}
function describe(change: ScanPointsChange, current: ScanPointsRound | null) {
  if (change.action === 'toggle')
    return `${change.enabled ? '开启' : '关闭'}第 ${current?.roundNo} 场「${current?.title}」的领取。已领积分和领取次数不变。`
  const s = change.settings
  return `${change.action === 'next' ? '新开一场，上次赠分已用于抵扣或已过期的会员可再领' : '修改本场，已领会员不能再领'}。${s.title} · ${s.enabled ? '按时开放' : '保持关闭'}，每人 ${s.points} 积分，共 ${s.claimLimit} 次，最多发放 ${number(exposure(s, change.action === 'edit' ? current : null))} 积分。北京时间 ${display(s.startsAt)} 至 ${display(s.endsAt)}，积分${validity(s)}。`
}
const toField = (date?: string | null) => (date ? display(date).replace(' ', 'T') : '')
function RoundForm({
  original,
  next,
  disabled,
  onCancel,
  onSave,
}: {
  original: ScanPointsRound | null
  next: boolean
  disabled: boolean
  onCancel: () => void
  onSave: (s: Settings) => void
}) {
  const [fixed, setFixed] = useState(!!original?.expiresAt),
    [error, setError] = useState('')
  const [points, setPoints] = useState(String(original?.points ?? defaultScanPoints)),
    [limit, setLimit] = useState(String(original?.claimLimit ?? ''))
  const counted = next ? null : original
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const d = new FormData(e.currentTarget),
      read = (k: string) => String(d.get(k) ?? '')
    try {
      const result = scanPointsSettings.safeParse({
        title: read('title'),
        enabled: d.has('enabled'),
        points: Number(points),
        claimLimit: Number(limit),
        startsAt: beijingDateTimeIso(read('startsAt')),
        endsAt: beijingDateTimeIso(read('endsAt')),
        validDays: fixed ? null : Number(read('validDays')),
        expiresAt: fixed ? beijingDateTimeIso(read('expiresAt')) : null,
      })
      if (!result.success) {
        setError(result.error.issues[0]?.message ?? '请核对活动设置')
        return
      }
      setError('')
      onSave(result.data)
    } catch {
      setError('请核对北京时间和有效期')
    }
  }
  return (
    <form onSubmit={submit} onChange={() => setError('')} className="sg-form">
      <strong>{next ? '新开一场 · 每人限领一次' : '修改本场 · 保留已领记录'}</strong>
      <label>
        活动名称
        <input required name="title" maxLength={60} defaultValue={original?.title ?? '到店领积分'} />
      </label>
      <div className="sg-pair">
        <label>
          每人赠送积分
          <input
            name="points"
            required
            type="number"
            inputMode="numeric"
            min={1}
            max={100000}
            value={points}
            onChange={(e) => setPoints(e.target.value)}
          />
        </label>
        <label>
          总领取次数
          <input
            name="claimLimit"
            required
            type="number"
            inputMode="numeric"
            min={Math.max(1, counted?.claimed ?? 0)}
            max={1000000}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
      </div>
      <p>
        每个会员限领一次
        {Number(limit) > 0 && Number(points) > 0
          ? ` · 本场最多发放 ${number((counted?.issued ?? 0) + Math.max(0, Number(limit) - (counted?.claimed ?? 0)) * Number(points))} 积分`
          : ''}
      </p>
      <div className="sg-dates">
        <label>
          开始领取（北京）
          <input
            required
            type="datetime-local"
            name="startsAt"
            defaultValue={next ? '' : toField(original?.startsAt)}
          />
        </label>
        <label>
          结束领取（北京）
          <input required type="datetime-local" name="endsAt" defaultValue={next ? '' : toField(original?.endsAt)} />
        </label>
      </div>
      <label>
        积分有效期
        <select name="mode" value={fixed ? 'fixed' : 'days'} onChange={(e) => setFixed(e.target.value === 'fixed')}>
          <option value="days">从领取时起算</option>
          <option value="fixed">统一到期时间</option>
        </select>
      </label>
      <label hidden={fixed}>
        领取后有效天数（每天 24 小时）
        <input
          type="number"
          disabled={fixed}
          required
          name="validDays"
          min={1}
          max={3650}
          defaultValue={original?.validDays ?? 7}
        />
      </label>
      <label hidden={!fixed}>
        积分到期（北京）
        <input
          type="datetime-local"
          disabled={!fixed}
          required
          name="expiresAt"
          defaultValue={next ? '' : toField(original?.expiresAt)}
        />
      </label>
      <label className="sg-enable">
        <input type="checkbox" name="enabled" defaultChecked={next || original?.enabled} />
        双方确认后按时开放领取
      </label>
      <p>到期自动停领，已领积分按领取时的规则使用。</p>
      {error && <p role="alert">{error}</p>}
      <div className="sg-actions">
        <button type="button" disabled={disabled} onClick={onCancel}>
          取消
        </button>
        <button className="sg-primary" disabled={disabled}>
          核对并申请
        </button>
      </div>
    </form>
  )
}

export function ScanPointsPanel({ api, auth }: { api: NormalizedApiClient; auth: StaffAuthView }) {
  const [board, setBoard] = useState<ScanPointsAdmin | null>(null),
    [notice, setNotice] = useState(''),
    [error, setError] = useState('')
  const [busy, setBusy] = useState(true),
    [editing, setEditing] = useState<'next' | 'edit' | null>(null)
  const { confirmAction } = useConfirmationDialog()
  const active = useRef(false),
    flight = useRef(false)
  const command = useMemo(
    () =>
      new DurableStaffCommand<ScanPointsCommand, { id: string }>(
        `scan-points:${auth.session.id}`,
        (body, key, context) =>
          api.postEndpoint(path, body, { idempotencyKey: key, channelRecovery: context.recovery }),
        undefined,
        true,
      ),
    [api, auth.session.id],
  )
  const [pending, setPending] = useState(false)
  const roles = scanPointsRoles(auth.employee.roleCodes, auth.permissions)
  const visible = useTaskSectionVisible()
  const reload = useCallback(async () => {
    const result = await api.getEndpoint<{ data: ScanPointsAdmin }>(path)
    if (active.current) setBoard(result.data)
  }, [api])
  const run = useCallback(
    async (work: () => Promise<void>) => {
      if (flight.current) return
      flight.current = true
      setBusy(true)
      setError('')
      setNotice('')
      try {
        await work()
      } catch (e) {
        if (active.current) setError(e instanceof Error ? e.message : '暂时无法办理，请重新核对')
      } finally {
        flight.current = false
        if (active.current) {
          setBusy(false)
          try {
            setPending(!!command.pending())
          } catch {
            setPending(true)
          }
        }
      }
    },
    [command],
  )
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const wasVisible = useRef(false)
  useEffect(() => {
    if (visible && !wasVisible.current && !editing) void run(reload)
    wasVisible.current = visible
  }, [visible, editing, run, reload])
  useEffect(() => {
    if (!visible || editing || !board?.current?.enabled || error) return
    const now = Date.parse(board.now)
    const next = [Date.parse(board.current.startsAt), Date.parse(board.current.endsAt)].find((t) => t > now)
    if (!next) return
    const timer = setTimeout(() => void run(reload), Math.min(next - now + 100, 2147483647))
    return () => clearTimeout(timer)
  }, [visible, editing, board, error, reload, run])
  const current = board?.current ?? null,
    request = board?.pending
  const expected = { roundId: current?.id ?? null, revision: current?.revision ?? 0 }
  function change(body?: ScanPointsCommand) {
    void run(async () => {
      const target = body?.kind === 'propose' ? body.change : request?.change
      if (body && target) {
        const confirming = body.kind === 'approve',
          dismiss = body.kind === 'dismiss'
        const title = dismiss ? '结束本次申请' : confirming ? '确认执行申请' : '确认提交申请'
        const ok = await confirmAction({
          title,
          description:
            describe(target, current) +
            (dismiss ? ' 放弃申请后维持原设置。' : confirming ? ' 确认后执行。' : ' 另一账号确认前维持原设置。'),
          confirmLabel: dismiss ? '放弃申请' : confirming ? '同意并执行' : '提交申请',
        })
        if (!active.current || !ok) return
      }
      if (body) await command.submit(body)
      else await command.recover()
      if (!active.current) return
      setEditing(null)
      await command.refresh(reload)
      setNotice(body?.kind === 'propose' ? '已提交，等待另一账号确认。' : '已核对最新活动。')
    })
  }
  function download() {
    void run(async () => {
      const { data } = await api.getEndpoint<{ data: { base64: string } }>(path + '/code')
      if (!active.current) return
      const link = document.createElement('a')
      link.download = 'M-BOX-扫码领积分.png'
      link.href = 'data:image/png;base64,' + data.base64
      link.click()
      setNotice('已请求下载固定码，换场后原码继续使用。')
    })
  }
  if (!roles.length) return null
  const status = !current ? '未设置' : board?.paused ? '门店暂停发分' : labels[roundState(current, board!.now)]
  const canStart = !current || !current.enabled || Date.parse(current.endsAt) <= Date.parse(board!.now)
  const own = request?.proposedBy === auth.employee.id
  const canApprove = request && !own && roles.includes(request.proposedAs === 'ADMIN' ? 'OWNER' : 'ADMIN')
  return (
    <section className="sg-panel" aria-label="扫码领积分设置">
      <header>
        <strong>
          <Gift size={18} />
          扫码领积分
        </strong>
        <button disabled={busy || !!editing} onClick={() => void run(reload)}>
          <RefreshCw size={15} />
          刷新
        </button>
      </header>
      {notice && <p role="status">{notice}</p>}
      {pending && (
        <button disabled={busy} onClick={() => change()}>
          核对上次提交结果
        </button>
      )}
      {!board && busy && <p>正在读取活动…</p>}
      {board && !editing && (
        <article>
          <div className="sg-row">
            <strong>{current ? `第 ${current.roundNo} 场 · ${current.title}` : '固定小程序码'}</strong>
            <span>{status}</span>
          </div>
          {current && (
            <>
              <div className="sg-numbers">
                <span>
                  每人积分<b>{number(current.points)}</b>
                </span>
                <span>
                  已领 / 总次数
                  <b>
                    {number(current.claimed)} / {number(current.claimLimit)}
                  </b>
                </span>
              </div>
              <p>已发 {number(current.issued)} 积分 · 每位会员限领一次</p>
              <p>
                北京时间 {display(current.startsAt)} 至 {display(current.endsAt)}
              </p>
              <p>积分{validity(current)}</p>
            </>
          )}
          {!request && (
            <div className="sg-actions">
              {current && (
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    change({ kind: 'propose', change: { ...expected, action: 'toggle', enabled: !current.enabled } })
                  }
                >
                  {current.enabled ? '申请关闭' : '申请开启'}
                </button>
              )}
              {current && (
                <button disabled={busy || pending} onClick={() => setEditing('edit')}>
                  修改本场
                </button>
              )}
              {canStart && (
                <button className="sg-primary" disabled={busy || pending} onClick={() => setEditing('next')}>
                  {current ? '新开一场' : '设置首场'}
                </button>
              )}
            </div>
          )}
        </article>
      )}
      {request && (
        <article className="sg-request">
          <strong>待{request.proposedAs === 'ADMIN' ? '老板' : '管理员'}确认</strong>
          <p>{describe(request.change, current)}</p>
          <div className="sg-actions">
            <button disabled={busy || pending} onClick={() => change({ kind: 'dismiss', requestId: request.id })}>
              {own ? '撤回申请' : '驳回'}
            </button>
            {canApprove && (
              <button
                className="sg-primary"
                disabled={busy || pending}
                onClick={() => change({ kind: 'approve', requestId: request.id })}
              >
                同意并执行
              </button>
            )}
          </div>
        </article>
      )}
      {editing && (
        <RoundForm
          original={current}
          next={editing === 'next'}
          disabled={busy || pending}
          onCancel={() => setEditing(null)}
          onSave={(settings) => change({ kind: 'propose', change: { ...expected, action: editing, settings } })}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {!editing && (
        <>
          <p>开关和改动由管理员、老板共同确认。暂停再开保留记录。跨场再领须上次赠分已抵扣至少 1 分或已过期。</p>
          <button disabled={busy} onClick={download}>
            <Download size={17} />
            下载固定小程序码
          </button>
          <p>换活动无需重新打印。转发图片也能领取，请控制总次数。关闭或不在领取时间内，扫码显示“活动暂未开放”。</p>
        </>
      )}
    </section>
  )
}
