import { randomUUID } from 'node:crypto'
import { ChannelBusinessError } from './channel-distribution-policy.js'
import { ChannelDistributionRepository } from './channel-distribution-repository.js'
import { LoyaltyRewardPosting } from './loyalty-reward-posting.js'
import { lockPointsRound, pointsBoard, publicPointsRound } from './scan-points-rounds.js'
import type { ScopedTransaction } from './transaction-runner.js'
import type { ScanPointsRound } from '../../src/shared/scan-points.js'

type Account = {
  membership_id: string
  customer_id: string
  available_points: number
  pending_recovery_points: number
}
const scope = (tx: ScopedTransaction) => [tx.scope.tenantId, tx.scope.storeId]
async function member(tx: ScopedTransaction, family: string[], lock = false) {
  return (
    await tx.query<Account>(
      `SELECT a.membership_id,a.customer_id,a.available_points,a.pending_recovery_points
    FROM mbox.loyalty_accounts a JOIN mbox.customer_memberships m
      ON (m.tenant_id,m.store_id,m.id)=(a.tenant_id,a.store_id,a.membership_id)
    WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.customer_id=ANY($3::uuid[]) AND m.status='active' AND a.redemption_status<>'closed'
    ORDER BY m.joined_at,m.id LIMIT 1 ${lock ? 'FOR UPDATE OF a,m' : ''}`,
      [...scope(tx), family],
    )
  ).rows[0]
}
async function receipt(tx: ScopedTransaction, roundId: string, family: string[], account: Account) {
  return (
    await tx.query<{ points: number; credited: number; expiresAt: string }>(
      `SELECT points,credited,expires_at::text AS "expiresAt"
    FROM mbox.scan_points_claims WHERE tenant_id=$1 AND store_id=$2 AND round_id=$3
    AND (customer_id=ANY($4::uuid[]) OR membership_id=$5) ORDER BY claimed_at LIMIT 1`,
      [...scope(tx), roundId, family, account.membership_id],
    )
  ).rows[0]
}
// The most recent grant follows the member across skipped rounds and merged identities.
// A debit can be just a hold. Count only settled checkout allocations net of restorations.
async function unusedPreviousGrant(tx: ScopedTransaction, family: string[], account: Account, now: string) {
  const result = await tx.query<{ expires: string }>(
    `WITH previous AS (
      SELECT ledger_id,expires_at FROM mbox.scan_points_claims
      WHERE tenant_id=$1 AND store_id=$2 AND (customer_id=ANY($3::uuid[]) OR membership_id=$4)
      ORDER BY claimed_at DESC,round_id DESC LIMIT 1
    )
    SELECT expires_at::text AS expires FROM previous p
    WHERE expires_at > $5::timestamptz AND NOT EXISTS (
      SELECT 1 FROM mbox.loyalty_point_lots l
      JOIN mbox.checkout_point_lots a ON (a.tenant_id,a.store_id,a.lot_id)=(l.tenant_id,l.store_id,l.id)
      JOIN mbox.checkout_point_holds h ON (h.tenant_id,h.store_id,h.quote_id)=(a.tenant_id,a.store_id,a.quote_id)
      WHERE l.tenant_id=$1 AND l.store_id=$2 AND l.source_ledger_entry_id=p.ledger_id
      AND h.status='consumed' AND a.points>a.restored_points
    )`,
    [...scope(tx), family, account.membership_id, now],
  )
  return result.rows[0] ? new Date(result.rows[0].expires).toISOString() : null
}

export async function previewPoints(tx: ScopedTransaction, customerId: string) {
  const board = await pointsBoard(tx)
  const offer = publicPointsRound(board)
  if (offer.state === 'closed') return offer
  const { family } = await new ChannelDistributionRepository(tx).verifiedCustomer(customerId)
  const account = await member(tx, family)
  if (!account) return { ...offer, needsMember: true }
  const claimed = await receipt(tx, offer.roundId, family, account)
  if (claimed) return { ...offer, state: 'claimed', ...claimed, expiresAt: new Date(claimed.expiresAt).toISOString() }
  if (offer.state !== 'open') return offer
  const retryAt = await unusedPreviousGrant(tx, family, account, board.now)
  return retryAt ? { ...offer, state: 'unused', retryAt } : offer
}

export async function claimPoints(
  tx: ScopedTransaction,
  customerId: string,
  input: { roundId: string; revision: number },
) {
  const identity = new ChannelDistributionRepository(tx)
  await identity.lockIdentity('shared')
  const { family } = await identity.verifiedCustomer(customerId)
  const account = await member(tx, family, true)
  if (!account) throw new ChannelBusinessError('请先登录有效会员账号')
  await lockPointsRound(tx)
  const previous = await receipt(tx, input.roundId, family, account)
  if (previous) return { ...previous, expiresAt: new Date(previous.expiresAt).toISOString(), reused: true }
  const board = await pointsBoard(tx, true)
  const offer = publicPointsRound(board)
  if (offer.state === 'closed' || !board.current) throw new ChannelBusinessError('活动暂未开放')
  if (offer.roundId !== input.roundId || offer.revision !== input.revision)
    throw new ChannelBusinessError('活动已更新，请刷新后再领取')
  if (offer.state === 'full') throw new ChannelBusinessError('本场已领完')
  if (await unusedPreviousGrant(tx, family, account, board.now))
    throw new ChannelBusinessError('上次赠分尚未用于抵扣，可在抵扣或过期后再领')
  const reserved = await tx.query(
    `UPDATE mbox.scan_points_rounds SET claimed=claimed+1,issued=issued+points
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND revision=$4 AND enabled AND claimed<claim_limit
      AND starts_at<=clock_timestamp() AND ends_at>clock_timestamp()`,
    [...scope(tx), input.roundId, input.revision],
  )
  if (reserved.rowCount !== 1) throw new ChannelBusinessError('活动状态已变化，请刷新')
  return postPoints(tx, account, board.current, board.now)
}

// Same posting order as other promotion awards. Only the net credit creates a spendable lot.
async function postPoints(tx: ScopedTransaction, account: Account, round: ScanPointsRound, now: string) {
  const source = randomUUID(),
    key = `scan-points:${source}`
  const { membership_id: membershipId, customer_id: customerId } = account
  const points = round.points,
    recovered = Math.min(points, account.pending_recovery_points),
    credited = points - recovered
  const expiresAt = round.expiresAt ?? new Date(Date.parse(now) + round.validDays! * 86400000).toISOString()
  const balance = account.available_points + credited
  const args = [...scope(tx), membershipId, customerId]
  await tx.query(
    `UPDATE mbox.loyalty_accounts SET available_points=$5,pending_recovery_points=pending_recovery_points-$6,
    redemption_status=CASE WHEN $6>0 AND pending_recovery_points=$6 AND redemption_status='suspended' THEN 'active' ELSE redemption_status END,
    updated_at=clock_timestamp() WHERE tenant_id=$1 AND store_id=$2 AND membership_id=$3 AND customer_id=$4`,
    [...args, balance, recovered],
  )
  await tx.query(
    'UPDATE mbox.customer_memberships SET points_balance=$4 WHERE tenant_id=$1 AND store_id=$2 AND id=$3',
    [...scope(tx), membershipId, balance],
  )
  const ledger = (
    await tx.query<{ id: string }>(
      `INSERT INTO mbox.loyalty_point_ledger
    (tenant_id,store_id,membership_id,customer_id,entry_type,points_delta,balance_after,source_type,source_id,reason,expires_at,idempotency_key,occurred_at)
    VALUES($1,$2,$3,$4,'earn',$5,$6,'campaign',$7,$8,$9,$10,$11) RETURNING id`,
      [
        ...args,
        points,
        account.available_points + points,
        source,
        '扫码领积分 · ' + round.title,
        expiresAt,
        key,
        now,
      ],
    )
  ).rows[0]!
  if (recovered)
    await tx.query(
      `INSERT INTO mbox.loyalty_point_ledger
    (tenant_id,store_id,membership_id,customer_id,entry_type,points_delta,balance_after,source_type,source_id,reason,idempotency_key,occurred_at)
    VALUES($1,$2,$3,$4,'reverse',$5,$6,'refund',$7,'扫码赠分优先抵扣待回收积分',$8,$9)`,
      [...args, -recovered, balance, source, key + ':recovery', now],
    )
  if (credited)
    await new LoyaltyRewardPosting(tx).createPointLot({
      membershipId,
      customerId,
      sourceLedgerEntryId: ledger.id,
      sourceType: 'promotion',
      sourceId: source,
      points: credited,
      availableAt: now,
      expiresAt,
      idempotencyKey: key + ':grant',
    })
  await tx.query(
    `INSERT INTO mbox.scan_points_claims(tenant_id,store_id,membership_id,customer_id,round_id,revision,
    ledger_id,claimed_at,expires_at,points,credited) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [...args, round.id, round.revision, ledger.id, now, expiresAt, points, credited],
  )
  return { points, credited, expiresAt, reused: false }
}
