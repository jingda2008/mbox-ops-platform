import type { GuestRequestContext } from './guest-request-context.js'
import { lockBoundGuestTablePosition } from './guest-table-authority.js'
import type { ActivityContactProtectionKeyring } from './personal-contact-protection.js'
import type { ScopedTransaction } from './transaction-runner.js'

/** Never expose a tablemate's contact or accept a client-supplied customer ID. */
export async function findCallableGuestOrder(tx: ScopedTransaction, guest: GuestRequestContext & {tableSessionId:string}, publicId: string) {
  if (!await lockBoundGuestTablePosition(tx, guest)) return null
  const result = await tx.query<{id:string; authorized:boolean}>(`
    SELECT o.id, EXISTS (SELECT 1 FROM mbox.guest_order_call_contacts c
      WHERE (c.tenant_id,c.store_id,c.order_id)=(o.tenant_id,o.store_id,o.id)) AS authorized
    FROM mbox.orders o JOIN mbox.table_sessions s ON (s.tenant_id,s.store_id,s.id)=(o.tenant_id,o.store_id,o.table_session_id)
    WHERE (o.tenant_id,o.store_id,o.table_session_id,o.public_id)=($1,$2,$3,$4)
      AND o.created_by_customer_id=$5 AND o.channel='guest_qr' AND s.status='open'
      AND o.status IN ('submitted','confirmed','fulfilling') AND o.payment_status<>'refunded'
      AND mbox.order_consumption_settled(o.tenant_id,o.store_id,o.id)
      AND NOT EXISTS (SELECT 1 FROM mbox.customer_memberships m
        WHERE (m.tenant_id,m.store_id,m.customer_id)=(o.tenant_id,o.store_id,mbox.canonical_customer_id($1,$2,$5))
          AND m.status IN ('active','suspended'))
    FOR SHARE OF s FOR UPDATE OF o
  `, [guest.scope.tenantId, guest.scope.storeId, guest.tableSessionId, publicId, guest.customerId])
  return result.rows[0] ?? null
}

export async function saveOrderCallContact(tx: ScopedTransaction, orderId: string, phone: string, protection: ActivityContactProtectionKeyring) {
  const contact = protection.protect(phone)
  await tx.query(`INSERT INTO mbox.guest_order_call_contacts
    (tenant_id,store_id,order_id,encrypted_contact,contact_hash,encryption_key_id)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
  [tx.scope.tenantId,tx.scope.storeId,orderId,Buffer.from(contact.encryptedBase64,'base64'),contact.hash,contact.keyId])
}
