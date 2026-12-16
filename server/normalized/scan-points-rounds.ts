import {
  scanPointsChangeSchema,
  scanPointsRoles,
  roundState,
  type ScanPointsAdmin,
  type ScanPointsBoard,
  type ScanPointsChange,
  type ScanPointsCommand,
  type ScanPointsPending,
  type ScanPointsRound,
} from '../../src/shared/scan-points.js'
import { ChannelBusinessError } from './channel-distribution-policy.js'
import { StaffAccessDeniedError, StaffAccessRepository, StaffNotFoundError } from './staff-access-repository.js'
import { LoyaltyOperationalControlRepository } from './loyalty-operational-control-repository.js'
import type { ScopedTransaction } from './transaction-runner.js'

export async function requirePointsOfficer(tx: ScopedTransaction, employeeId: string) {
  try {
    const access = await new StaffAccessRepository(tx).resolve(employeeId)
    const roles = scanPointsRoles(access.roleCodes, access.permissions)
    if (roles.length) return roles
  } catch (e) {
    if (!(e instanceof StaffNotFoundError)) throw e
  }
  throw new StaffAccessDeniedError('需要管理员或老板账号')
}

// Read the latest round only AFTER the lock. A waiter must see a newly approved replacement.
// The lock is separate from checkout and there is no lock on read-only page loads.
export async function lockPointsRound(tx: ScopedTransaction) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    `scan-points:${tx.scope.tenantId}:${tx.scope.storeId}`,
  ])
}
const scope = (tx: ScopedTransaction) => [tx.scope.tenantId, tx.scope.storeId]
export async function pointsBoard(tx: ScopedTransaction, lockControl = false): Promise<ScanPointsBoard> {
  const paused =
    (await new LoyaltyOperationalControlRepository(tx).state('points_accrual', lockControl)).state === 'paused'
  const current =
    (
      await tx.query<ScanPointsRound>(
        `SELECT id,round_no AS "roundNo",revision,title,enabled,points,
    starts_at::text AS "startsAt",ends_at::text AS "endsAt",valid_days AS "validDays",expires_at::text AS "expiresAt",
    claim_limit AS "claimLimit",claimed,issued::float8 AS issued
    FROM mbox.scan_points_rounds r WHERE tenant_id=$1 AND store_id=$2 ORDER BY round_no DESC LIMIT 1`,
        scope(tx),
      )
    ).rows[0] ?? null
  const now = (await tx.query<{ instant: string }>('SELECT clock_timestamp()::text AS instant')).rows[0]!.instant
  if (current) {
    current.startsAt = new Date(current.startsAt).toISOString()
    current.endsAt = new Date(current.endsAt).toISOString()
    if (current.expiresAt) current.expiresAt = new Date(current.expiresAt).toISOString()
  }
  return { current, now: new Date(now).toISOString(), paused }
}
export async function pointsAdmin(tx: ScopedTransaction): Promise<ScanPointsAdmin> {
  const pending =
    (
      await tx.query<ScanPointsPending>(
        `SELECT id,change,proposed_by AS "proposedBy",
    proposed_as AS "proposedAs",proposed_at::text AS "proposedAt" FROM mbox.scan_points_requests
    WHERE tenant_id=$1 AND store_id=$2 AND decision IS NULL`,
        scope(tx),
      )
    ).rows[0] ?? null
  return { ...(await pointsBoard(tx)), pending }
}
function validate(change: ScanPointsChange, { current, now }: ScanPointsBoard) {
  if (change.roundId !== (current?.id ?? null) || change.revision !== (current?.revision ?? 0))
    throw new ChannelBusinessError('活动已更新，请刷新后重新核对')
  if (change.action === 'next') {
    if (current?.enabled && Date.parse(current.endsAt) > Date.parse(now))
      throw new ChannelBusinessError('请先停发当前活动，或等活动结束后再开新一场')
  } else if (!current) throw new ChannelBusinessError('请先创建第一场活动')
  if (change.action === 'toggle') {
    if (current!.enabled === change.enabled) throw new ChannelBusinessError('开关已变化，请刷新')
    if (change.enabled && Date.parse(current!.endsAt) <= Date.parse(now))
      throw new ChannelBusinessError('活动已结束，请调整领取时间')
    return
  }
  if (change.action === 'edit' && change.settings.claimLimit < current!.claimed)
    throw new ChannelBusinessError('总次数不能低于本场已领取次数')
  if (Date.parse(change.settings.endsAt) <= Date.parse(now))
    throw new ChannelBusinessError('领取结束时间已过，请重新设置')
}

async function apply(tx: ScopedTransaction, employeeId: string, change: ScanPointsChange, board: ScanPointsBoard) {
  validate(change, board)
  const args = [...scope(tx), employeeId]
  if (change.action === 'toggle') {
    await tx.query(
      `UPDATE mbox.scan_points_rounds SET enabled=$4,updated_by=$3,revision=revision+1,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND id=$5`,
      [...args, change.enabled, change.roundId],
    )
    return
  }
  const s = change.settings
  const values = [...args, s.title, s.enabled, s.startsAt, s.endsAt, s.validDays, s.expiresAt, s.claimLimit, s.points]
  if (change.action === 'next') {
    await tx.query(
      `INSERT INTO mbox.scan_points_rounds(tenant_id,store_id,updated_by,title,enabled,starts_at,ends_at,valid_days,expires_at,claim_limit,points,round_no)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [...values, (board.current?.roundNo ?? 0) + 1],
    )
  } else {
    await tx.query(
      `UPDATE mbox.scan_points_rounds SET updated_by=$3,title=$4,enabled=$5,starts_at=$6,ends_at=$7,
      valid_days=$8,expires_at=$9,claim_limit=$10,points=$11,revision=revision+1,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND id=$12`,
      [...values, change.roundId],
    )
  }
}
export async function changePointsRound(tx: ScopedTransaction, employeeId: string, input: ScanPointsCommand) {
  await lockPointsRound(tx)
  const roles = await requirePointsOfficer(tx, employeeId)
  const board = await pointsAdmin(tx),
    pending = board.pending
  if (input.kind === 'propose') {
    if (pending) throw new ChannelBusinessError('已有待确认的申请，请先处理')
    validate(input.change, board)
    return (
      await tx.query<{ id: string }>(
        `INSERT INTO mbox.scan_points_requests(tenant_id,store_id,proposed_by,proposed_as,change)
      VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id`,
        [...scope(tx), employeeId, roles[0], JSON.stringify(input.change)],
      )
    ).rows[0]!
  }
  if (!pending || pending.id !== input.requestId) throw new ChannelBusinessError('该申请已处理，请刷新核对')
  let role = roles[0]!
  if (input.kind === 'approve') {
    const other = pending.proposedAs === 'ADMIN' ? 'OWNER' : 'ADMIN'
    if (employeeId === pending.proposedBy || !roles.includes(other))
      throw new ChannelBusinessError('需要另一角色的不同账号确认')
    const proposerRoles = await requirePointsOfficer(tx, pending.proposedBy).catch(error => {
      if (error instanceof StaffAccessDeniedError) return []
      throw error
    })
    if (!proposerRoles.some(role => role === pending.proposedAs))
      throw new ChannelBusinessError('发起人权限已变化，请驳回后重新提交')
    role = other
    await apply(tx, employeeId, scanPointsChangeSchema.parse(pending.change), board)
  }
  await tx.query(
    `UPDATE mbox.scan_points_requests SET decision=$4,decided_by=$5,decided_as=$6,decided_at=clock_timestamp()
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND decision IS NULL`,
    [...scope(tx), pending.id, input.kind === 'approve' ? 'approved' : 'dismissed', employeeId, role],
  )
  return { id: pending.id }
}

export function publicPointsRound({ current, now, paused }: ScanPointsBoard) {
  if (!current || paused) return { state: 'closed' as const }
  const state = roundState(current, now)
  if (state === 'off' || state === 'ended' || state === 'scheduled')
    return { state: 'closed' as const, opensAt: state === 'scheduled' ? current.startsAt : null }
  const { id, revision, title, endsAt, points, validDays, expiresAt } = current
  return { state, roundId: id, revision, title, endsAt, points, validDays, expiresAt }
}
