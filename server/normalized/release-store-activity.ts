import { Pool } from 'pg'
import { assertRuntimeDatabasePool } from './runtime-database-identity.js'
import { ScopedPostgresTransactionRunner, type StoreScope } from './transaction-runner.js'

export type ReleaseMode = 'rolling' | 'analytics' | 'scan-points-397' | 'sponsor-399' | 'schema' | 'maintenance'
export interface StoreActivity extends Record<string, unknown> {
  stores: number
  activeTables: number
  newOrders: number
  recentPayments: number
  olderPayments: number
  releasedFollowups: number
  processingRefunds: number
  readOnly: boolean
  followupDigest?: string
  pointsConflicts?: number
  unmappedBatches?: number
  appliedTabs?: number
}

// Aggregate only. No individual order identifiers or financial records leave PostgreSQL.
const approvedFollowups399 = '51fe0c9c14fb9b735366418cc61a2cb916332a839de565284c0f12cc55bc2025'

export function assessStoreActivity(snapshot: StoreActivity, mode: ReleaseMode) {
  if (!['rolling', 'analytics', 'scan-points-397', 'sponsor-399', 'schema', 'maintenance'].includes(mode)) throw new Error('Unknown release mode')
  const counts = [snapshot.activeTables, snapshot.newOrders, snapshot.recentPayments,
    snapshot.olderPayments, snapshot.releasedFollowups, snapshot.processingRefunds]
  if (snapshot.releasedFollowups > snapshot.olderPayments || snapshot.stores !== 1 || snapshot.readOnly !== true ||
      counts.some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error('Cannot verify read-only activity for exactly one store')
  }
  const blockers: string[] = []
  if (snapshot.recentPayments) blockers.push('payment_in_progress')
  if (snapshot.processingRefunds) blockers.push('refund_in_progress')
  // The activation script binds these additions to reviewed migration hashes.
  // Released attempts still require financial follow-up. No payment state changes here.
  const sponsor = mode === 'sponsor-399'
  if (sponsor) {
    if (snapshot.followupDigest !== approvedFollowups399) blockers.push('unreviewed_followups')
    if (snapshot.pointsConflicts !== 0 || snapshot.appliedTabs !== 0 || snapshot.unmappedBatches !== 0)
      blockers.push('points_migration_overlap')
  }
  const isolated = mode === 'analytics' || mode === 'scan-points-397' || sponsor
  const pending = isolated ? snapshot.olderPayments - snapshot.releasedFollowups : snapshot.olderPayments
  if (mode !== 'rolling' && pending) blockers.push('unresolved_payment')
  if (mode === 'maintenance' && snapshot.activeTables) blockers.push('active_tables')
  return { mode, status: blockers.length ? 'hold' : 'pass', blockers, snapshot }
}

export async function readStoreActivity(runner: ScopedPostgresTransactionRunner, scope: StoreScope, mode: ReleaseMode = 'schema') {
  const review = mode === 'sponsor-399'
  // Direct orders and batch allocations must both be considered. Keep these
  // projections out of earlier release modes, including pre-tab schemas.
  const related = review ? `, impacted AS (
        SELECT order_id FROM attempts WHERE order_id IS NOT NULL UNION
        SELECT a.order_id FROM attempts p JOIN mbox.order_payment_allocations a ON a.batch_id=p.order_batch_id
          AND a.tenant_id=$1 AND a.store_id=$2
      )` : ''
  const checks = review ? `(SELECT encode(sha256(convert_to(encode(sha256(convert_to(COALESCE(string_agg(concat_ws(':',id,COALESCE(order_id::text,'-'),
            COALESCE(order_batch_id::text,'-'),amount_minor),',' ORDER BY id),''),'UTF8')),'hex'),'UTF8')),'hex') FROM attempts) AS "followupDigest",
        (SELECT count(*)::int FROM impacted i WHERE
          EXISTS (SELECT 1 FROM mbox.tab_points_requests t WHERE t.tenant_id=$1 AND t.store_id=$2 AND t.order_id=i.order_id)
          OR EXISTS (SELECT 1 FROM mbox.checkout_coupon_order_links l JOIN mbox.checkout_point_holds h USING(tenant_id,store_id,quote_id)
            WHERE l.tenant_id=$1 AND l.store_id=$2 AND l.order_id=i.order_id AND h.status='held')) AS "pointsConflicts",
        (SELECT count(*)::int FROM mbox.tab_points_requests WHERE tenant_id=$1 AND store_id=$2 AND state='applied') AS "appliedTabs",
        (SELECT count(*)::int FROM attempts p WHERE p.order_batch_id IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM mbox.order_payment_allocations a WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.batch_id=p.order_batch_id)) AS "unmappedBatches",` : ''
  return runner.run(scope, async tx => {
    // One snapshot. Count only unresolved attempts; an explicitly released
    // retry no longer owns the bill. Include live provider actions even on
    // an old order. Never emit transaction or customer identifiers.
    const result = await tx.query<StoreActivity>(`
      WITH attempts AS (
        SELECT ${review ? 'p.id,p.order_id,p.order_batch_id,p.amount_minor,' : ''}
          (p.updated_at >= now() - interval '30 minutes'
          OR COALESCE(r.lease_until > now(),false)
          OR EXISTS (SELECT 1 FROM mbox.payment_provider_actions a
            WHERE a.payment_id=p.id AND a.tenant_id=$1 AND a.store_id=$2
              AND a.state IN ('creating','ready','unknown') AND a.expires_at>now())) AS recent,
          (p.provider='postar' AND p.status='pending' AND r.released_at <= now() - interval '30 minutes'
            AND ((r.phase='released' AND r.stop_reason IS NULL)
              OR (r.phase='stopped' AND r.automatic_query_stopped_at IS NOT NULL
                AND r.stop_reason IN ('historical_system_attempt_review','finance_review_required','provider_query_window_expired')))) AS followup
        FROM mbox.payments p
        LEFT JOIN mbox.payment_reconciliation_states r
          ON r.payment_id=p.id AND r.tenant_id=p.tenant_id AND r.store_id=p.store_id
        WHERE p.tenant_id=$1 AND p.store_id=$2 AND p.status IN ('created','pending')
          AND p.retry_released_at IS NULL
      )${related}
      SELECT ${checks} current_setting('transaction_read_only')='on' AS "readOnly",
        (SELECT count(*)::int FROM mbox.stores WHERE tenant_id=$1 AND id=$2) AS stores,
        (SELECT count(*)::int FROM mbox.table_sessions WHERE tenant_id=$1 AND store_id=$2
          AND status IN ('open','closing')) AS "activeTables",
        (SELECT count(*)::int FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2
          AND created_at>=now()-interval '5 minutes') AS "newOrders",
        (SELECT count(*)::int FROM attempts WHERE recent) AS "recentPayments",
        (SELECT count(*)::int FROM attempts WHERE NOT recent) AS "olderPayments",
        (SELECT count(*)::int FROM attempts WHERE NOT recent AND followup) AS "releasedFollowups",
        (SELECT count(*)::int FROM mbox.refunds WHERE tenant_id=$1 AND store_id=$2
          AND status='processing') AS "processingRefunds"
    `, [scope.tenantId, scope.storeId])
    const snapshot = result.rows[0]
    if (!snapshot) throw new Error('Missing store activity')
    return snapshot
  }, { readOnly: true })
}

export async function checkReleaseStoreActivity(mode: string) {
  if (mode !== 'rolling' && mode !== 'analytics' && mode !== 'scan-points-397' && mode !== 'sponsor-399' && mode !== 'schema' && mode !== 'maintenance') throw new Error('Invalid release mode')
  const { DATABASE_URL: url, MBOX_TENANT_ID: tenantId, MBOX_STORE_ID: storeId,
    MBOX_RELEASE_SHA: releaseSha, MBOX_RELEASE_IMAGE_DIGEST: imageDigest } = process.env
  if (!url || !tenantId || !storeId || !releaseSha || !imageDigest) throw new Error('Missing release identity')
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 4000,
    statement_timeout: 5000, options: '-c default_transaction_read_only=on', application_name: 'release-store-check' })
  try {
    await assertRuntimeDatabasePool(pool, url)
    const snapshot = await readStoreActivity(new ScopedPostgresTransactionRunner(pool), { tenantId, storeId }, mode)
    return { releaseSha, imageDigest, checkedAt: new Date().toISOString(), ...assessStoreActivity(snapshot, mode) }
  } finally {
    await pool.end()
  }
}
