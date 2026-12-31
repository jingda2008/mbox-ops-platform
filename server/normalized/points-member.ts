import type {ScopedTransaction} from './transaction-runner.js'
import type {ActivityContactProtectionKeyring} from './personal-contact-protection.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'

// Only call after checking employee scope. An identifier can identify a payer, never authorize payment.
export async function pointsMember(tx:ScopedTransaction,value:string,protection?:ActivityContactProtectionKeyring){
 const text=value.trim(),digits=text.replace(/[\s-]/g,'')
 const phone=/^(?:\+?86)?(1[3-9]\d{9})$/.exec(digits)?.[1]
 const normalized=phone?'+86'+phone:/^\+[1-9]\d{7,14}$/.test(digits)?digits:null
 if(normalized&&!protection)throw new CheckoutCartPricingError('手机号验证服务暂不可用，请改用非手机号格式的会员号或联系经理')
 const hashes=normalized&&protection?protection.protectPhone(normalized).matchHashes:[]
 const rows=(await tx.query<{root:string|null;id:string;customer_id:string;member_no:string;tail:string|null}>(`
   WITH identities AS (
     SELECT mbox.canonical_customer_id($1,$2,v.customer_id) AS root FROM mbox.customer_verified_contacts v
     WHERE v.tenant_id=$1 AND v.store_id=$2 AND v.contact_type='phone' AND v.processing_status='active'
       AND v.revoked_at IS NULL AND v.contact_hash=ANY($4::text[])
     UNION
     SELECT mbox.canonical_customer_id($1,$2,old.customer_id)
       FROM mbox.customer_memberships old WHERE old.tenant_id=$1 AND old.store_id=$2 AND old.member_no=$3
   )
   SELECT source.root,m.id,m.customer_id,m.member_no,
     (SELECT right(v.masked_value,4) FROM mbox.customer_verified_contacts v
       WHERE v.tenant_id=$1 AND v.store_id=$2 AND v.contact_type='phone' AND v.processing_status='active'
       AND v.revoked_at IS NULL AND mbox.canonical_customer_id($1,$2,v.customer_id)=m.customer_id
       ORDER BY (v.contact_hash=ANY($4::text[])) DESC,v.verified_at DESC,v.id LIMIT 1) tail
   FROM identities source
   LEFT JOIN mbox.customers c ON c.tenant_id=$1 AND c.store_id=$2 AND c.id=source.root
     AND c.status='active' AND c.merged_into_customer_id IS NULL
   LEFT JOIN mbox.customer_memberships m ON m.tenant_id=$1 AND m.store_id=$2 AND m.customer_id=c.id AND m.status='active'
   LIMIT 2`,
    [tx.scope.tenantId,tx.scope.storeId,text,hashes])).rows
 if(!rows.length)throw new CheckoutCartPricingError('未找到有效会员，请核对完整手机号或会员号')
 if(rows.length!==1)throw new CheckoutCartPricingError('号码对应多个会员，请先核实会员身份')
 const match=rows[0]!
 if(!match.root)throw new CheckoutCartPricingError('会员合并关系异常，请联系经理核实')
 if(!match.id)throw new CheckoutCartPricingError('会员已停用或没有有效主账户，请联系经理核实')
 return match
}
