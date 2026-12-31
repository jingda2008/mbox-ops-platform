import type {SponsorTender} from '../../src/shared/sponsor-tender.js'
import type {ScopedTransaction} from './transaction-runner.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import type {SubmitOrderCommand} from './commerce-command-service.js'

export class DuplicateSponsorOrder extends CheckoutCartPricingError {
 constructor(readonly orderNo:string){
   super('本桌刚有相同代付单 '+orderNo+'，请核实是否确实需要再上一份')
 }
}

type CheckedItem={productId:string;quantity:number;unitPriceMinor:number;productSnapshot:Record<string,unknown>}
export function checkSponsorItems(grant:SponsorTender,items:readonly CheckedItem[]){
 const reviewed=new Map(grant.reviewed.map(line=>[line.productId,line]))
 if(!items.length||reviewed.size!==grant.reviewed.length||reviewed.size!==items.length)
   throw new CheckoutCartPricingError('请重新确认全部代付菜品，仅支持原价单品')
 for(const item of items){
   const line=reviewed.get(item.productId)
   const snapshot=item.productSnapshot
   const source=snapshot.source as {specification?:unknown}|null
   if(!line||line.name!==snapshot.name||line.quantity!==item.quantity||line.unitPriceMinor!==item.unitPriceMinor||
      line.specification!==(typeof source?.specification==='string'?source.specification:'')||snapshot.productKind==='bundle'||snapshot.priceType!=='standard')
     throw new CheckoutCartPricingError('菜品、规格、数量或原价已变化，请刷新后重新确认')
 }
}

// Identical orders with different staff keys are possible. Explicitly acknowledge the most recent
// matching public order, never silently drop a genuine second round.
export async function reviewSponsorRepeat(tx:ScopedTransaction,session:string,grant:SponsorTender,lines:SubmitOrderCommand['lines']){
 const duplicate=(await tx.query<{public_id:string}>(`SELECT o.public_id FROM mbox.sponsored_orders x
    JOIN mbox.orders o ON o.id=x.order_id JOIN mbox.tab_points_requests b ON b.id=x.request_id
    WHERE x.tenant_id=$1 AND x.store_id=$2 AND x.sponsor_id=$3 AND x.table_session_id=$4
      AND o.created_at>clock_timestamp()-interval '90 seconds' AND o.status NOT IN ('draft','cancelled')
      AND b.points=$5 AND jsonb_array_length(b.lines)=jsonb_array_length($6::jsonb) AND b.lines @> $6::jsonb
    ORDER BY o.created_at DESC,o.id DESC LIMIT 1`,[tx.scope.tenantId,tx.scope.storeId,grant.id,session,grant.points,
      JSON.stringify(lines.map(l=>({productId:l.productId,quantity:l.quantity})))])).rows[0]
 if(duplicate&&duplicate.public_id!==grant.repeatOf)throw new DuplicateSponsorOrder(duplicate.public_id)
}
