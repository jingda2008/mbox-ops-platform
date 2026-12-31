import {createHash} from 'node:crypto'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import type {ScopedTransaction} from './transaction-runner.js'

type Operation='authorize'|'revoke'|'batch'|'order'
export const sponsorDigest=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex')

// Re-authorize the employee before calling. The receipt is committed together with the business change.
export async function withSponsorReceipt<T extends {id:string}>(tx:ScopedTransaction,employee:string,key:string,
 operation:Operation,body:unknown,apply:()=>Promise<T>):Promise<T>{
 if(!/^[A-Za-z0-9._:-]{8,128}$/.test(key))throw new CheckoutCartPricingError('请核对代付请求编号')
 const args=[tx.scope.tenantId,tx.scope.storeId,employee,key]
 const fingerprint=sponsorDigest([operation,body])
 await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['sponsor:'+args.join(':')])
 const prior=(await tx.query<{fingerprint:string;result:T}>(`SELECT fingerprint,result FROM mbox.points_sponsor_receipts
   WHERE tenant_id=$1 AND store_id=$2 AND employee_id=$3 AND request_key=$4`,args)).rows[0]
 if(prior){
   if(prior.fingerprint!==fingerprint)throw new CheckoutCartPricingError('原请求内容已变化，请核对原记录')
   return prior.result
 }
 const result=await apply()
 await tx.query(`INSERT INTO mbox.points_sponsor_receipts(tenant_id,store_id,employee_id,request_key,operation,fingerprint,sponsor_id,result)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[...args,operation,fingerprint,result.id,JSON.stringify(result)])
 return result
}
