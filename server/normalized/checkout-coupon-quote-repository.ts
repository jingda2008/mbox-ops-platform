import {checkoutPointValueMinor} from './loyalty-rule-display.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import {quoteCheckoutCart} from './checkout-cart-pricing.js'
import {OrderRepository} from './order-repository.js'
import {DEFAULT_STACKING_POLICY} from './stacking-pricing.js'
import {createHash,randomUUID} from 'node:crypto'
import type {ScopedTransaction} from './transaction-runner.js'
import {CheckoutCouponRepository,type CheckoutCouponSelection} from './checkout-coupon-repository.js'
import {GuestSharedCartRepository} from './guest-shared-cart-repository.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import {CustomerRepository} from './customer-repository.js'
import {readCheckoutQuote} from './checkout-quote-reader.js'

export class CheckoutCouponQuoteRepository{
  constructor(private readonly tx:ScopedTransaction){}
  private get scope(){return[this.tx.scope.tenantId,this.tx.scope.storeId]}
  async prepare(input:{points?:number;customerId:string;tableSessionId:string;expectedGeneration:number;expectedVersion:number;selections:readonly CheckoutCouponSelection[];requestKey:string}){
    if(!/^[A-Za-z0-9:_-]{8,128}$/.test(input.requestKey))throw new CheckoutCartPricingError('报价请求编号无效')
    const customer=await new CustomerRepository(this.tx).resolveCanonical(input.customerId)
    const selections=input.selections.map(s=>({...s})).sort((a,b)=>a.portionId.localeCompare(b.portionId))
    const fingerprint=createHash('sha256').update(JSON.stringify({tableSessionId:input.tableSessionId,customerId:customer.id,generation:input.expectedGeneration,version:input.expectedVersion,selections,...(input.points?{points:input.points}:{})})).digest('hex')
    const lock=await this.tx.query<{ok:boolean}>('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS ok',[`coupon-quote:${this.scope.join(':')}:${customer.id}:${input.requestKey}`])
    if(!lock.rows[0]?.ok)throw new CheckoutCartPricingError('同一报价正在处理，请稍后核对')
    const previous=(await this.tx.query<{id:string;request_fingerprint:string}>('SELECT id,request_fingerprint FROM mbox.checkout_coupon_quotes WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 AND request_key=$4',[...this.scope,customer.id,input.requestKey])).rows[0]
    if(previous){if(previous.request_fingerprint!==fingerprint)throw new CheckoutCartPricingError('同一报价请求的选择已改变，请重新确认');return{...await this.find(previous.id,customer.id),replayed:true}}
    const cart=await new GuestSharedCartRepository(this.tx,input.customerId).readOpen(input.tableSessionId,`GSC${randomUUID().replaceAll('-','').toUpperCase()}`)
    let pointsPolicyId:string|null=null
    if(input.points!==undefined && (!Number.isSafeInteger(input.points)||input.points<1||input.points>2_000_000_000||selections.length))throw new CheckoutCartPricingError('积分必须为正整数，且不能与优惠券叠加')
    const pointsRule=input.points===undefined?null:await new CheckoutPointsRepository(this.tx).available(customer.id)
    if(pointsRule && input.points!>pointsRule.availablePoints)throw new CheckoutCartPricingError('可用积分不足，请重新选择')
    pointsPolicyId=pointsRule?.policyId??null
    const quote=input.points===undefined
      ? await new CheckoutCouponRepository(this.tx).quote({...input,customerId:customer.id,cart,channel:'guest_qr'})
      : await quoteCheckoutCart(new OrderRepository(this.tx,customer.id),cart,{...input,channel:'guest_qr',policy:{...DEFAULT_STACKING_POLICY,allowPoints:true,allowBundlePrice:true,allowCheckoutUpgrade:true},effects:[{id:'points',stage:'points',kind:'amount_off',value:input.points*checkoutPointValueMinor,unitIds:cart.lines.flatMap(line=>line.portionIds??[]),minimumSpendMinor:0}]})
    if(input.points!==undefined && quote.price.discountMinor!==input.points*checkoutPointValueMinor)throw new CheckoutCartPricingError('所选积分超过本单金额，请减少积分')
    const row=(await this.tx.query<{id:string}>(`INSERT INTO mbox.checkout_coupon_quotes(tenant_id,store_id,cart_id,cart_generation,cart_version,table_session_id,customer_id,subtotal_minor,discount_minor,payable_minor,currency,expires_at,request_key,request_fingerprint,points_used,points_policy_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+interval '2 minutes',$12,$13,$14,$15) RETURNING id`,[...this.scope,cart.id,cart.generation,cart.version,cart.tableSessionId,customer.id,quote.price.subtotalMinor,quote.price.discountMinor,quote.price.payableMinor,quote.currency,input.requestKey,fingerprint,input.points??0,pointsPolicyId])).rows[0]!
    for(const line of quote.lineAllocations){
      const portionId=quote.portionIds[line.requestIndex]!
      await this.tx.query(`INSERT INTO mbox.checkout_coupon_quote_lines(tenant_id,store_id,quote_id,request_index,portion_id,product_id,standard_minor,discount_minor,line_fingerprint,benefit_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[...this.scope,row.id,line.requestIndex,portionId,line.productId,line.unitPriceMinor,line.discountAmountMinor,line.lineFingerprint,selections.find(s=>s.portionId===portionId)?.benefitId??null])
    }
    await this.tx.query('INSERT INTO mbox.checkout_coupon_quote_seals(tenant_id,store_id,quote_id) VALUES($1,$2,$3)',[...this.scope,row.id])
    return{...await this.find(row.id,customer.id),replayed:false}
  }
  async find(id:string,customerId:string){
    return readCheckoutQuote(this.tx, id, customerId)
  }
}
