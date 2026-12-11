import type { ScopedTransaction } from './transaction-runner.js'

// Staff issue and guest checkout both hold the table lock. A newer issuance
// supersedes even an adopted proposal created by an earlier server version.
export async function isCurrentAdoptedProposal(tx: ScopedTransaction, session: string, customer: string, id: string) {
  const result = await tx.query(`
    SELECT 1 FROM mbox.assisted_points_proposals p
    WHERE p.tenant_id=$1 AND p.store_id=$2 AND p.table_session_id=$3
      AND p.customer_id=mbox.canonical_customer_id($1,$2,$4) AND p.id=$5 AND p.status='adopted'
      AND NOT EXISTS (
        SELECT 1 FROM mbox.assisted_points_proposals newer
        WHERE (newer.tenant_id,newer.store_id,newer.table_session_id)=(p.tenant_id,p.store_id,p.table_session_id)
          AND newer.created_at>p.created_at
      )`, [tx.scope.tenantId,tx.scope.storeId,session,customer,id])
  return result.rows.length>0
}
