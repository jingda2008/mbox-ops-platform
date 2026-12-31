import {randomUUID} from 'node:crypto'
import type {ScopedTransaction} from './transaction-runner.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import {readCheckoutPoints} from './checkout-points-view.js'
import {appendAuditEvent} from './command-executor.js'
import {cashierAccess,grants,sponsorFeatures} from './points-sponsorship.js'
import {applySponsorDebit,facts} from './existing-tab-points.js'
import {sponsorDigest,withSponsorReceipt} from './sponsor-receipt.js'
import {orderHasPendingTableCreditSql,orderHasUnpostedCaptureSql} from './verified-capture-sql.js'

type Actor={employeeId:string;businessDate:string}
type Picked={orderNo:string;version:string}
const scope=(tx:ScopedTransaction)=>[tx.scope.tenantId,tx.scope.storeId]
const fail=(message:string)=>new CheckoutCartPricingError(message)

export async function sponsorList(tx:ScopedTransaction,actor:Actor,orderNo?:string){
 await cashierAccess(tx,actor.employeeId)
 const groups=await tx.query(`SELECT a.id,home.table_code AS home,home.table_session_id AS session,
   right(m.member_no,4) AS tail,a.cap,a.who,a.created_at AS "createdAt",a.expires_at AS expires,
   (a.revoked_at IS NULL AND a.expires_at>clock_timestamp() AND s.status='open'
    AND s.location_version=home.location_version AND t.code=home.table_code
    AND s.minimum_spend_mode IS DISTINCT FROM 'prepaid' AND m.status='active'
    AND c.status='active' AND c.merged_into_customer_id IS NULL) AS active,
   e.display_name AS operator,coalesce((SELECT sum(b.points) FROM mbox.sponsored_orders x
       JOIN mbox.tab_points_requests b ON b.id=x.request_id WHERE x.sponsor_id=a.id),0)::int AS used
   FROM mbox.points_sponsorships a JOIN mbox.points_sponsorship_tables home ON home.sponsor_id=a.id AND home.home
   JOIN mbox.table_sessions s ON s.id=home.table_session_id JOIN mbox.tables t ON t.id=s.table_id
   JOIN mbox.employees e ON e.id=a.authorized_by
   JOIN mbox.customer_memberships m ON m.id=a.membership_id JOIN mbox.customers c ON c.id=a.customer_id
   WHERE a.tenant_id=$1 AND a.store_id=$2 AND ($3::text IS NULL OR EXISTS(
     SELECT 1 FROM mbox.sponsored_orders x JOIN mbox.orders o ON o.id=x.order_id WHERE x.sponsor_id=a.id AND o.public_id=$3))
   ORDER BY active DESC,a.created_at DESC LIMIT 100`,[...scope(tx),orderNo??null])
 return {groups:groups.rows,batch:sponsorFeatures().batch}
}

type Candidate={id:string;orderNo:string;session:string;code:string;points:number;businessDate:string;createdAt:string;
                prior:boolean;items:{name:string;quantity:number;amount:number}[];stamp:string;blocked:boolean}
// A list is only a preview. Confirm under the grant, original desk, order and points locks.
// Never infer permission to pay an old bill solely from the table code.
async function candidates(tx:ScopedTransaction,id:string,orderNos?:string[]){
 const rows=await tx.query<Candidate>(`SELECT o.id,o.public_id AS "orderNo",s.id AS session,l.table_code AS code,
   (o.total_amount_minor/100)::int AS points,o.business_date::text AS "businessDate",o.created_at AS "createdAt",
   o.created_at<a.created_at AS prior,
   jsonb_agg(jsonb_build_object('name',coalesce(i.product_snapshot->>'name','菜品'),'quantity',i.quantity,
        'amount',i.total_amount_minor) ORDER BY i.id) AS items,
   jsonb_build_array(s.location_version,o.updated_at,o.created_by_employee_id,a.membership_id,
        jsonb_agg(jsonb_build_array(i.id,i.product_id,i.quantity,i.total_amount_minor,i.product_snapshot,i.status) ORDER BY i.id))::text AS stamp,
   (bool_or(i.status='cancelled' OR i.parent_order_item_id IS NOT NULL OR i.discount_amount_minor<>0 OR i.total_amount_minor<=0 OR i.unit_price_minor%100<>0)
     OR o.total_amount_minor%100<>0 OR mbox.order_collection_due_amount(o.tenant_id,o.store_id,o.id)<>o.total_amount_minor
     OR EXISTS(SELECT 1 FROM mbox.tab_points_requests b WHERE b.order_id=o.id AND b.state IN('pending','applied'))
     OR EXISTS(SELECT 1 FROM mbox.order_payment_facts f WHERE f.order_id=o.id AND f.status IN('created','pending','succeeded','partially_refunded','refunded'))
     OR EXISTS(SELECT 1 FROM mbox.orders orders WHERE orders.id=o.id AND (${orderHasPendingTableCreditSql}))
     OR (${orderHasUnpostedCaptureSql})
     OR EXISTS(SELECT 1 FROM mbox.checkout_coupon_order_links cl WHERE cl.order_id=o.id)
     OR EXISTS(SELECT 1 FROM mbox.loyalty_order_awards aw WHERE aw.order_id=o.id)
     OR EXISTS(SELECT 1 FROM mbox.order_refund_facts r WHERE r.order_id=o.id AND r.status NOT IN('rejected','cancelled'))
     OR EXISTS(SELECT 1 FROM mbox.item_after_sales_cases r WHERE r.order_id=o.id AND r.status NOT IN('rejected','cancelled'))) AS blocked
   FROM mbox.points_sponsorships a JOIN mbox.points_sponsorship_tables l ON l.sponsor_id=a.id
   JOIN mbox.table_sessions s ON s.id=l.table_session_id JOIN mbox.tables t ON t.id=s.table_id
   JOIN mbox.orders o ON o.table_session_id=s.id JOIN mbox.order_items i ON i.order_id=o.id
   WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.id=$3 AND a.expires_at>clock_timestamp() AND a.revoked_at IS NULL
    AND s.status='open' AND s.minimum_spend_mode IS DISTINCT FROM 'prepaid' AND s.location_version=l.location_version AND t.code=l.table_code
    AND o.channel='staff_assisted' AND o.settlement_mode='table_tab' AND o.created_by_employee_id IS NOT NULL
    AND o.created_by_customer_id IS NULL AND o.status NOT IN ('draft','cancelled') AND o.payment_status='unpaid'
    AND o.total_amount_minor>0 AND o.discount_amount_minor=0 AND o.currency='CNY'
    AND ($4::text[] IS NULL OR o.public_id=ANY($4::text[]))
   GROUP BY o.id,s.id,l.table_code,a.id ORDER BY o.created_at DESC,o.id LIMIT 101`,[...scope(tx),id,orderNos??null])
 return rows.rows.map(({stamp,...row})=>({...row,version:sponsorDigest([id,row.id,stamp])}))
}

export async function sponsorDetails(tx:ScopedTransaction,actor:Actor,id:string){
 await cashierAccess(tx,actor.employeeId)
 const home=(await tx.query<{session:string}>('SELECT table_session_id AS session FROM mbox.points_sponsorship_tables WHERE sponsor_id=$1 AND home',[id])).rows[0]
 if(!home)throw fail('找不到本店代付记录')
 const grant=(await grants(tx,home.session)).find(g=>g.id===id)
 const paid=await tx.query<{orderNo:string;code:string;businessDate:string;operator:string;points:number;batch:string|null}>(`SELECT o.public_id AS "orderNo",l.table_code AS code,
  o.business_date::text AS "businessDate",e.display_name AS operator,b.points,r.result->>'batch' AS batch
  FROM mbox.sponsored_orders x JOIN mbox.orders o ON o.id=x.order_id JOIN mbox.tab_points_requests b ON b.id=x.request_id
  JOIN mbox.employees e ON e.id=b.employee_id JOIN mbox.points_sponsorship_tables l ON l.sponsor_id=x.sponsor_id AND l.table_session_id=x.table_session_id
  LEFT JOIN mbox.points_sponsor_receipts r ON r.sponsor_id=x.sponsor_id AND r.operation='batch' AND (r.result->'orderNos') ? o.public_id
  WHERE x.tenant_id=$1 AND x.store_id=$2 AND x.sponsor_id=$3 ORDER BY b.confirmed_at DESC`,[...scope(tx),id])
 const refunds=await readCheckoutPoints(tx,paid.rows.map(o=>o.orderNo),true)
 const batch=!!grant&&sponsorFeatures().batch
 const rows=batch?await candidates(tx,id):[]
 return {id,active:!!grant,batch,tables:grant?.tables??[],remaining:grant?.remaining??0,truncated:rows.length>100,
   paid:paid.rows.map(o=>({...o,receipt:refunds.get(o.orderNo)})),
   orders:rows.slice(0,100).map(o=>({orderNo:o.orderNo,code:o.code,items:o.items,prior:o.prior,points:o.points,
     businessDate:o.businessDate,createdAt:o.createdAt,version:o.version,blocked:o.blocked}))}
}

export async function settleSponsorBatch(tx:ScopedTransaction,actor:Actor,id:string,selected:Picked[],consent:boolean,key:string,checkOnly=false){
 await cashierAccess(tx,actor.employeeId)
 if(!consent||!selected.length||selected.length>50||new Set(selected.map(p=>p.orderNo)).size!==selected.length)
   throw fail('请逐单核实付款会员同意承担的原挂账，每次最多 50 单')
 const picks=[...selected].sort((a,b)=>a.orderNo.localeCompare(b.orderNo))
 return withSponsorReceipt(tx,actor.employeeId,key,'batch',{id,picks},async()=>{
   // A lost response may be checked after a restart or after disabling new settlements.
   // Seal an absent key as uncommitted so a late original request cannot subsequently charge it.
   if(checkOnly){
     if(!(await tx.query('SELECT 1 FROM mbox.points_sponsorships WHERE tenant_id=$1 AND store_id=$2 AND id=$3',[...scope(tx),id])).rowCount)
       throw fail('找不到本店授权，请核查原请求')
     return {id,batch:null,orderNos:picks.map(p=>p.orderNo),total:0,remaining:null}
   }
   if(!sponsorFeatures().batch)throw fail('已暂停原挂账批结，原单及已结记录仍可核对')
   const orderNos=picks.map(p=>p.orderNo)
   // Do not acquire row locks for unrelated orders even with a forged list.
   const check=async()=>{
    const rows=await candidates(tx,id,orderNos)
    if(rows.length!==picks.length||picks.some(p=>!rows.some(o=>!o.blocked&&o.orderNo===p.orderNo&&o.version===p.version)))
      throw fail('原单、桌次或收款状态已变，整批未扣分，请刷新后重选')
    return rows
   }
   await check()
   await tx.query('SELECT id FROM mbox.points_sponsorships WHERE id=$1 FOR UPDATE',[id])
   await tx.query(`SELECT s.id FROM mbox.points_sponsorship_tables l JOIN mbox.table_sessions s ON s.id=l.table_session_id
       WHERE l.sponsor_id=$1 ORDER BY s.id FOR UPDATE OF s`,[id])
   const originals=[]
   for(const orderNo of orderNos)originals.push(await facts(tx,orderNo))
   const rows=await check()
   const total=rows.reduce((sum,row)=>sum+row.points,0)
   const [grant]=await grants(tx,rows[0]!.session,id)
   if(!grant||!Number.isSafeInteger(total)||total<1||grant.remaining<total)throw fail('授权已失效或剩余额度不足，整批未扣分')
   const balance=await new CheckoutPointsRepository(tx).available(grant.customer_id)
   if(total>balance.availablePoints)throw fail('会员实时可用积分不足，整批未扣分')
   for(const [index,original] of originals.entries()){
     const orderNo=orderNos[index]!,row=rows.find(o=>o.orderNo===orderNo)!
     if(row.id!==original.o.id||row.session!==original.o.session||!grant.tables.includes(row.code))throw fail('原桌或订单已变化')
     await applySponsorDebit(tx,actor.employeeId,orderNo,{id,points:row.points},grant.customer_id,original)
   }
   if(!(await grants(tx,rows[0]!.session,id)).length)throw fail('授权在办理期间失效，整批未扣分')
   const result={id,batch:randomUUID(),orderNos,total,remaining:grant.remaining-total}
   await appendAuditEvent(tx,{actor:{type:'employee',employeeId:actor.employeeId},action:'points.sponsorship.batch',objectType:'points_sponsorship',
     objectId:id,businessDate:actor.businessDate,reason:'当面逐单核实付款人同意结清所选原挂账',afterData:result})
   return result
 })
}
