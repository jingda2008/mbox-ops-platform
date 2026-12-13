import type {ScopedTransaction} from './transaction-runner.js'
import {ItemQuantityConflict} from './order-item-quantity-plan.js'

interface SourceLot extends Record<string,unknown>{id:string;inventory_item_id:string;quantity:string;status:'reserved'|'consumed'|'released';movement_id:string|null}

/** Allocates existing inventory evidence without issuing a new sale or changing balances. */
export class ItemUnitInventoryAllocation {
  constructor(private readonly tx:ScopedTransaction){}
  private get scope(){return [this.tx.scope.tenantId,this.tx.scope.storeId]}

  async initialize(itemId:string):Promise<'allocated'|'untracked'|'unresolved'>{
    const item=(await this.tx.query<{quantity:number;untracked:boolean}>(`SELECT quantity,
      product_snapshot->>'inventoryControlMode'='not_managed' AS untracked
      FROM mbox.order_items WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`,[...this.scope,itemId])).rows[0]
    if(!item)throw new ItemQuantityConflict('QUANTITY_FACTS_CONFLICT','原商品库存证据不存在')
    const existing=(await this.tx.query<{state:string}>(`SELECT inventory_evidence_state AS state FROM mbox.order_item_quantity_units
      WHERE tenant_id=$1 AND store_id=$2 AND order_item_id=$3 ORDER BY unit_index FOR UPDATE`,[...this.scope,itemId])).rows
    if(existing.length!==item.quantity)throw new ItemQuantityConflict('QUANTITY_FACTS_CONFLICT','原商品数量记录尚未完整建立')
    if(existing.every(unit=>unit.state==='allocated'))return 'allocated'
    if(existing.every(unit=>unit.state==='untracked'))return 'untracked'
    if(existing.some(unit=>unit.state!=='unresolved'))throw new ItemQuantityConflict('QUANTITY_FACTS_CONFLICT','库存份数证据不完整')
    // Legacy partial returns do not identify exact units. Do not allocate their remainder by guessing.
    const returns=(await this.tx.query<{found:boolean}>(`SELECT EXISTS(SELECT 1 FROM mbox.inventory_movements
      WHERE tenant_id=$1 AND store_id=$2 AND order_item_id=$3 AND quantity_delta>0 AND movement_type='return') AS found`,[...this.scope,itemId])).rows[0]?.found
    if(returns)return 'unresolved'
    let lots=(await this.tx.query<SourceLot>(`SELECT id,inventory_item_id,quantity::text,status,movement_id
      FROM mbox.inventory_order_reservations WHERE tenant_id=$1 AND store_id=$2 AND order_item_id=$3 ORDER BY inventory_item_id,id FOR UPDATE`,[...this.scope,itemId])).rows
    const fromReservations=lots.length>0
    if(!fromReservations)lots=(await this.tx.query<SourceLot>(`SELECT id,inventory_item_id,(-quantity_delta)::text AS quantity,'consumed'::text AS status,id AS movement_id
      FROM mbox.inventory_movements WHERE tenant_id=$1 AND store_id=$2 AND order_item_id=$3 AND movement_type='sale' AND quantity_delta<0
      ORDER BY inventory_item_id,occurred_at,id`,[...this.scope,itemId])).rows
    if(lots.length===0){
      if(item.untracked){await this.setState(itemId,'untracked');return 'untracked'}
      return 'unresolved'
    }
    // Check all sources before inserting; an indivisible microscopic lot remains a review item.
    for(const lot of lots){
      if(!['reserved','consumed','released'].includes(lot.status))return 'unresolved'
      if(lot.status==='consumed'&&!lot.movement_id)return 'unresolved'
      const precision=(await this.tx.query<{valid:boolean}>(`SELECT bool_and(
        round($1::numeric*(n+1)/$2::integer,6)-round($1::numeric*n/$2::integer,6)>0) AS valid
        FROM generate_series(0,$2::integer-1) n`,[lot.quantity,item.quantity])).rows[0]?.valid
      if(!precision)return 'unresolved'
    }
    for(const lot of lots){
      await this.tx.query(`INSERT INTO mbox.order_item_unit_inventory(tenant_id,store_id,unit_id,inventory_item_id,reservation_id,original_movement_id,quantity,status,consumption_movement_id)
        SELECT $1,$2,unit.id,$4,$5::uuid,$6::uuid,
          round($7::numeric*(unit.unit_index+1)/$8::integer,6)-round($7::numeric*unit.unit_index/$8::integer,6),$9,$6::uuid
        FROM mbox.order_item_quantity_units unit WHERE unit.tenant_id=$1 AND unit.store_id=$2 AND unit.order_item_id=$3`,
      [...this.scope,itemId,lot.inventory_item_id,fromReservations?lot.id:null,lot.movement_id,lot.quantity,item.quantity,lot.status])
    }
    await this.setState(itemId,'allocated')
    return 'allocated'
  }

  private async setState(itemId:string,state:'allocated'|'untracked'){
    await this.tx.query(`UPDATE mbox.order_item_quantity_units SET inventory_evidence_state=$4,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND order_item_id=$3`,[...this.scope,itemId,state])
  }
}
