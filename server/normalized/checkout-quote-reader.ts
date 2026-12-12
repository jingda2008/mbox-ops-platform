import type { ScopedTransaction } from './transaction-runner.js'
import { CustomerRepository } from './customer-repository.js'
import { CheckoutCartPricingError } from './checkout-cart-pricing.js'
import { isCurrentAdoptedProposal } from './assisted-points-status.js'

interface QuoteRow extends Record<string,unknown>{points_used:number;id:string;cart_id:string;cart_generation:string;cart_version:string;table_session_id:string;customer_id:string;subtotal_minor:string;discount_minor:string;payable_minor:string;currency:string;expires_at:string;request_key:string;request_fingerprint:string;current:boolean}

// Read within the caller's existing transaction and store scope. No quote,
// inventory reservation or order authorization is created by this lookup.
export async function readCheckoutQuote(tx: ScopedTransaction, id: string, customerId: string) {
  const scope = [tx.scope.tenantId, tx.scope.storeId]
  const customer=await new CustomerRepository(tx).resolveCanonical(customerId)
  const row=(await tx.query<QuoteRow>(`SELECT q.*,q.expires_at::text,(q.expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM mbox.guest_shared_carts c WHERE c.tenant_id=q.tenant_id AND c.store_id=q.store_id AND c.id=q.cart_id AND c.status='open' AND c.generation=q.cart_generation AND c.version=q.cart_version)) AS current FROM mbox.checkout_coupon_quotes q WHERE q.tenant_id=$1 AND q.store_id=$2 AND q.id=$3 AND mbox.canonical_customer_id(q.tenant_id,q.store_id,q.customer_id)=$4`,[...scope,id,customer.id])).rows[0]
  if(!row)throw new CheckoutCartPricingError('报价不存在或不属于当前会员')
  const assistedId=/^assisted-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(row.request_key)?.[1]
  const assistedProposalReplaced=!!assistedId && !await isCurrentAdoptedProposal(tx,row.table_session_id,customer.id,assistedId)
  const lines=(await tx.query<{request_index:number;portion_id:string;product_id:string;standard_minor:string;discount_minor:string;line_fingerprint:string;benefit_id:string|null}>('SELECT * FROM mbox.checkout_coupon_quote_lines WHERE tenant_id=$1 AND store_id=$2 AND quote_id=$3 ORDER BY request_index',[...scope,id])).rows
  return{pointsUsed:row.points_used,id:row.id,cartId:row.cart_id,generation:Number(row.cart_generation),version:Number(row.cart_version),customerId:customer.id,tableSessionId:row.table_session_id,
    subtotalMinor:Number(row.subtotal_minor),discountMinor:Number(row.discount_minor),payableMinor:Number(row.payable_minor),currency:row.currency,expiresAt:row.expires_at,current:row.current && !assistedProposalReplaced,assistedProposalReplaced,
    orderAuthorization:false as const,inventoryReserved:false as const,couponsReserved:false as const,
    lines:lines.map(l=>({requestIndex:l.request_index,portionId:l.portion_id,productId:l.product_id,standardMinor:Number(l.standard_minor),discountMinor:Number(l.discount_minor),lineFingerprint:l.line_fingerprint,benefitId:l.benefit_id}))}
}
