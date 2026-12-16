import type { ScopedTransaction } from './transaction-runner.js'
import { LoyaltyTierBenefitRepository } from './loyalty-tier-benefit-repository.js'
import { assertPostgresBigInt, bigint, leastCommonMultiple, roundExact, safeRewardInteger } from './loyalty-reward-math.js'

// Award and recollection must post against the caller's existing transaction and locks.
export class LoyaltyRewardPosting {
  constructor(private readonly transaction: ScopedTransaction) {}

  async applyExactCarry(input: Readonly<{
    membershipId: string
    policyVersionId: string
    currency: string
    rewardKind: 'points' | 'growth'
    denominator: bigint
    roundingMode: 'floor' | 'nearest'
    numeratorDelta: bigint
  }>): Promise<number> {
    assertPostgresBigInt(input.denominator, 'loyalty carry denominator')
    if (input.denominator <= 0n) throw new RangeError('Loyalty carry denominator must be positive')
    assertPostgresBigInt(input.numeratorDelta, 'loyalty carry contribution')
    await this.transaction.query(`
      INSERT INTO mbox.loyalty_reward_carry_balances (
        tenant_id,store_id,membership_id,policy_version_id,currency,reward_kind,denominator,rounding_mode
      ) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::bigint,$8)
      ON CONFLICT (tenant_id,store_id,membership_id,policy_version_id,currency,reward_kind) DO NOTHING
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId, input.membershipId,
      input.policyVersionId, input.currency, input.rewardKind, input.denominator.toString(), input.roundingMode,
    ])
    const selected = await this.transaction.query<{
      id: string; denominator: string | number; remainder_numerator: string | number
      rounding_mode: 'floor' | 'nearest'
    }>(`
      SELECT id,denominator,remainder_numerator,rounding_mode
      FROM mbox.loyalty_reward_carry_balances
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND membership_id=$3::uuid
        AND policy_version_id=$4::uuid AND currency=$5 AND reward_kind=$6
      FOR UPDATE
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId, input.membershipId,
      input.policyVersionId, input.currency, input.rewardKind,
    ])
    const carry = selected.rows[0]
    if (!carry || carry.rounding_mode !== input.roundingMode) {
      throw new Error('Loyalty exact carry identity does not match its frozen policy')
    }
    const previousDenominator = bigint(carry.denominator, 'loyalty carry denominator')
    const denominator = leastCommonMultiple(previousDenominator, input.denominator)
    const total = bigint(carry.remainder_numerator, 'loyalty carry remainder')
      * (denominator / previousDenominator)
      + input.numeratorDelta * (denominator / input.denominator)
    const settled = roundExact(total, denominator, input.roundingMode)
    const remainder = total - settled * denominator
    assertPostgresBigInt(remainder, 'loyalty carry remainder')
    await this.transaction.query(`
      UPDATE mbox.loyalty_reward_carry_balances
      SET remainder_numerator=$4::bigint,denominator=$5::bigint
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId, carry.id, remainder.toString(), denominator.toString(),
    ])
    return safeRewardInteger(settled, 'Exact loyalty carry reward')
  }

  async createPointLot(input: Readonly<{
    membershipId: string
    customerId: string
    sourceLedgerEntryId: string
    sourceType: 'order' | 'supplement' | 'adjust' | 'restore' | 'promotion'
    sourceId: string
    points: number
    availableAt: string
    expiresAt: string | null
    idempotencyKey: string
  }>): Promise<void> {
    const inserted = await this.transaction.query<{ id: string }>(`
      INSERT INTO mbox.loyalty_point_lots (
        tenant_id, store_id, membership_id, customer_id, source_ledger_entry_id,
        source_type, source_id, original_points, remaining_points,
        available_at, expires_at, status
      ) VALUES (
        $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$8,
        $9::timestamptz,$10::timestamptz,'available'
      ) RETURNING id
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId,
      input.membershipId, input.customerId, input.sourceLedgerEntryId,
      input.sourceType, input.sourceId, input.points, input.availableAt, input.expiresAt,
    ])
    const lot = inserted.rows[0]
    if (!lot) throw new Error('Loyalty point lot was not inserted')
    const movementSourceType = input.sourceType === 'adjust' ? 'manual' : input.sourceType
    await this.transaction.query(`
      INSERT INTO mbox.loyalty_point_lot_movements (
        tenant_id, store_id, lot_id, movement_type, points_delta, balance_after,
        source_type, source_id, idempotency_key, occurred_at
      ) VALUES ($1::uuid,$2::uuid,$3::uuid,'grant',$4,$4,$5,$6,$7,$8::timestamptz)
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId, lot.id,
      input.points, movementSourceType, input.sourceId, input.idempotencyKey, input.availableAt,
    ])
  }

  async evaluateMembershipTier(
    membershipId: string,
    occurredAt: string,
    sourceId: string,
    sourceType: 'automatic_growth' | 'period_review' = 'automatic_growth',
  ): Promise<void> {
    const selected = await this.transaction.query<{
      policy_id: string
      evaluation_window_months: number
      tier_period_months: number
      downgrade_grace_days: number
      silver_upgrade_growth: number
      silver_retain_growth: number
      gold_upgrade_growth: number
      gold_retain_growth: number
      current_tier: 'member' | 'silver' | 'gold'
      rolling_growth: string | number
      period_id: string | null
      period_ends_at: string | null
      period_grace_ends_at: string | null
    }>(`
      SELECT policy.id AS policy_id, policy.evaluation_window_months,
        policy.tier_period_months, policy.downgrade_grace_days,
        policy.silver_upgrade_growth, policy.silver_retain_growth,
        policy.gold_upgrade_growth, policy.gold_retain_growth,
        account.current_tier,
        COALESCE((
          SELECT SUM(ledger.growth_delta)
          FROM mbox.loyalty_growth_ledger ledger
          WHERE ledger.tenant_id=account.tenant_id AND ledger.store_id=account.store_id
            AND ledger.membership_id=account.membership_id
            AND ledger.occurred_at >= $4::timestamptz - make_interval(months => policy.evaluation_window_months)
            AND ledger.occurred_at <= $4::timestamptz
        ),0)::bigint AS rolling_growth,
        period.id AS period_id, period.ends_at::text AS period_ends_at,
        period.grace_ends_at::text AS period_grace_ends_at
      FROM mbox.loyalty_accounts account
      JOIN mbox.loyalty_tier_policy_versions policy
        ON policy.tenant_id=account.tenant_id AND policy.store_id=account.store_id
       AND policy.status='published' AND policy.effective_from <= $4::timestamptz
       AND (policy.effective_until IS NULL OR policy.effective_until > $4::timestamptz)
      LEFT JOIN mbox.membership_tier_periods period
        ON period.tenant_id=account.tenant_id AND period.store_id=account.store_id
       AND period.membership_id=account.membership_id AND period.status IN ('active','grace')
      WHERE account.tenant_id=$1::uuid AND account.store_id=$2::uuid
        AND account.membership_id=$3::uuid
      ORDER BY policy.version DESC, policy.id DESC LIMIT 1
      FOR UPDATE OF account, policy
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, membershipId, occurredAt])
    const row = selected.rows[0]
    if (!row) return
    const tierBenefits = new LoyaltyTierBenefitRepository(this.transaction)
    await tierBenefits.expireMembershipDue(membershipId, occurredAt)
    const growth = Math.max(0, Number(row.rolling_growth))
    const rank = { member: 0, silver: 1, gold: 2 } as const
    let target: 'member' | 'silver' | 'gold' = growth >= row.gold_upgrade_growth
      ? 'gold' : growth >= row.silver_upgrade_growth ? 'silver' : 'member'
    let eventType: 'upgraded' | 'downgraded' | 'retained' | null = null
    if (rank[target] > rank[row.current_tier]) {
      eventType = 'upgraded'
    } else if (rank[target] < rank[row.current_tier]) {
      const reviewAt = row.period_grace_ends_at ?? row.period_ends_at
      if (reviewAt === null || Date.parse(reviewAt) > Date.parse(occurredAt)) return
      if (row.current_tier === 'gold' && growth >= row.gold_retain_growth) target = 'gold'
      else if (row.current_tier === 'silver' && growth >= row.silver_retain_growth) target = 'silver'
      eventType = target === row.current_tier ? 'retained' : 'downgraded'
    } else {
      const reviewAt = row.period_grace_ends_at ?? row.period_ends_at
      if (row.period_id === null || reviewAt === null || Date.parse(reviewAt) > Date.parse(occurredAt)) return
      eventType = 'retained'
    }

    if (row.period_id !== null) {
      await this.transaction.query(`
        UPDATE mbox.membership_tier_periods
        SET status='completed', review_growth=$4, review_result=$5, reviewed_at=$6::timestamptz
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
      `, [
        this.transaction.scope.tenantId, this.transaction.scope.storeId,
        row.period_id, growth, eventType, occurredAt,
      ])
    }
    if (target !== row.current_tier) {
      await this.transaction.query(`
        UPDATE mbox.loyalty_accounts SET current_tier=$4
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND membership_id=$3::uuid
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, membershipId, target])
      await this.transaction.query(`
        UPDATE mbox.customer_memberships SET level=$4
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, membershipId, target])
    }
    if (target !== 'member') {
      await this.transaction.query(`
        INSERT INTO mbox.membership_tier_periods (
          tenant_id, store_id, membership_id, policy_version_id, tier,
          starts_at, ends_at, grace_ends_at, status, qualification_growth
        ) VALUES (
          $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6::timestamptz,
          $6::timestamptz + make_interval(months => $7),
          $6::timestamptz + make_interval(months => $7, days => $8),
          'active',$9
        )
      `, [
        this.transaction.scope.tenantId, this.transaction.scope.storeId,
        membershipId, row.policy_id, target, occurredAt,
        row.tier_period_months, row.downgrade_grace_days, growth,
      ])
    }
    const insertedEvent = await this.transaction.query<{ id: string }>(`
      WITH inserted AS (
        INSERT INTO mbox.membership_tier_events (
          tenant_id, store_id, membership_id, policy_version_id, event_type,
          from_tier, to_tier, evaluated_growth, reason, source_type, source_id, occurred_at
        ) VALUES (
          $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7,$8,
          '按已发布等级规则和成长值事实自动评估',$9,$10,$11::timestamptz
        ) ON CONFLICT (tenant_id, store_id, membership_id, source_type, source_id, event_type)
          DO NOTHING
        RETURNING id
      )
      SELECT id FROM inserted
      UNION ALL
      SELECT id FROM mbox.membership_tier_events
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND membership_id=$3::uuid
        AND source_type=$9 AND source_id=$10 AND event_type=$5
      LIMIT 1
    `, [
      this.transaction.scope.tenantId, this.transaction.scope.storeId,
      membershipId, row.policy_id, eventType, row.current_tier, target,
      growth, sourceType, sourceId, occurredAt,
    ])
    const tierEventId = insertedEvent.rows[0]?.id
    if (!tierEventId) throw new Error('Membership tier event was not resolved')
    await tierBenefits.reconcileTierEvent(tierEventId)
  }
}
