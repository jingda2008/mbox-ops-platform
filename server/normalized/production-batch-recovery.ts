import type { ProductionStation } from '../../src/shared/kitchen-production.js'
import type { ScopedTransaction } from './transaction-runner.js'

export async function hasRecoverableProductionBatch(tx: ScopedTransaction, station: ProductionStation): Promise<boolean> {
  // The queue needs only existence. Keep both board recovery conditions:
  // equipment awaiting release, or at least one actionable unfinished unit.
  const result = await tx.query<{found:boolean}>(`
    SELECT EXISTS(SELECT 1 FROM mbox.kitchen_production_batches batch
      WHERE batch.tenant_id=$1 AND batch.store_id=$2 AND batch.station_code=$3
        AND ((batch.equipment IS NOT NULL AND batch.released_at IS NULL) OR EXISTS (
          SELECT 1 FROM mbox.kitchen_production_units part
          JOIN mbox.order_item_quantity_units unit ON (unit.tenant_id,unit.store_id,unit.id)=(part.tenant_id,part.store_id,part.unit_id)
          JOIN mbox.kds_tasks task ON (task.tenant_id,task.store_id,task.id)=(part.tenant_id,part.store_id,part.kds_task_id)
          JOIN mbox.order_items item ON (item.tenant_id,item.store_id,item.id)=(unit.tenant_id,unit.store_id,unit.order_item_id)
          JOIN mbox.orders original ON (original.tenant_id,original.store_id,original.id)=(item.tenant_id,item.store_id,item.order_id)
          JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(original.tenant_id,original.store_id,original.table_session_id)
          WHERE (part.tenant_id,part.store_id,part.batch_id)=(batch.tenant_id,batch.store_id,batch.id)
            AND unit.production_state IN ('unmade','started') AND NOT unit.operationally_stopped
            AND task.status NOT IN ('failed','cancelled') AND session.status IN ('open','closing')
            AND NOT EXISTS(SELECT 1 FROM mbox.quantity_remake_units remake
              WHERE (remake.tenant_id,remake.store_id,remake.unit_id)=(unit.tenant_id,unit.store_id,unit.id))
        ))) AS found
  `, [tx.scope.tenantId, tx.scope.storeId, station])
  return result.rows[0]?.found === true
}
