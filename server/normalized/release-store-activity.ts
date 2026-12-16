import { Pool } from 'pg'
import { assertRuntimeDatabasePool } from './runtime-database-identity.js'
import { ScopedPostgresTransactionRunner, type StoreScope } from './transaction-runner.js'

export type ReleaseMode = 'rolling' | 'analytics' | 'scan-points-397' | 'schema' | 'maintenance'
export interface StoreActivity extends Record<string, unknown> {
  stores: number
  activeTables: number
  newOrders: number
  recentPayments: number
  olderPayments: number
  releasedFollowups: number
  processingRefunds: number
  readOnly: boolean
}

export function assessStoreActivity(snapshot: StoreActivity, mode: ReleaseMode) {
  if (!['rolling', 'analytics', 'scan-points-397', 'schema', 'maintenance'].includes(mode)) throw new Error('Unknown release mode')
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
  const isolated = mode === 'analytics' || mode === 'scan-points-397'
  const pending = isolated ? snapshot.olderPayments - snapshot.releasedFollowups : snapshot.olderPayments
  if (mode !== 'rolling' && pending) blockers.push('unresolved_payment')
  if (mode === 'maintenance' && snapshot.activeTables) blockers.push('active_tables')
  return { mode, status: blockers.length ? 'hold' : 'pass', blockers, snapshot }
}

export async function readStoreActivity(runner: ScopedPostgresTransactionRunner, scope: StoreScope) {
  return runner.run(scope, async tx => {
    // One snapshot. Count only unresolved attempts; an explicitly released
    // retry no longer owns the bill. Include live provider actions even on
    // an old order. Never emit transaction or customer identifiers.
    const result = await tx.query<StoreActivity>(`
      WITH attempts AS (
        SELECT (p.updated_at >= now() - interval '30 minutes'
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
      )
      SELECT current_setting('transaction_read_only')='on' AS "readOnly",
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
  if (mode !== 'rolling' && mode !== 'analytics' && mode !== 'scan-points-397' && mode !== 'schema' && mode !== 'maintenance') throw new Error('Invalid release mode')
  const { DATABASE_URL: url, MBOX_TENANT_ID: tenantId, MBOX_STORE_ID: storeId,
    MBOX_RELEASE_SHA: releaseSha, MBOX_RELEASE_IMAGE_DIGEST: imageDigest } = process.env
  if (!url || !tenantId || !storeId || !releaseSha || !imageDigest) throw new Error('Missing release identity')
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 4000,
    statement_timeout: 5000, options: '-c default_transaction_read_only=on', application_name: 'release-store-check' })
  try {
    await assertRuntimeDatabasePool(pool, url)
    const snapshot = await readStoreActivity(new ScopedPostgresTransactionRunner(pool), { tenantId, storeId })
    return { releaseSha, imageDigest, checkedAt: new Date().toISOString(), ...assessStoreActivity(snapshot, mode) }
  } finally {
    await pool.end()
  }
}
