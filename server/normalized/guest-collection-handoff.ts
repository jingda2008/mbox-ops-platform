// Used for both bill recovery and write-side eligibility. Callers verify ownership separately.
export function collectionHandoffEligible(order: 'o' | 'ordering'): string {
  return `${order}.channel='guest_qr' AND ${order}.settlement_mode='immediate_payment'
        AND ${order}.status NOT IN ('draft','cancelled') AND ${order}.fulfillment_state='awaiting_payment'
        AND (${order}.fulfillment_expires_at IS NULL OR ${order}.fulfillment_expires_at>clock_timestamp())
        AND EXISTS (SELECT 1 FROM mbox.order_payment_facts p JOIN mbox.payment_provider_actions a
          ON (a.tenant_id,a.store_id,a.payment_id)=(p.tenant_id,p.store_id,p.id)
          WHERE (p.tenant_id,p.store_id,p.order_id)=(${order}.tenant_id,${order}.store_id,${order}.id)
            AND p.status='failed' AND a.state='failed' AND starts_with(a.last_error_code,'POSTAR_CREATE_JSAPI_IP_RISK_REJECTED'))
        AND NOT EXISTS (SELECT 1 FROM mbox.order_payment_facts p
          WHERE (p.tenant_id,p.store_id,p.order_id)=(${order}.tenant_id,${order}.store_id,${order}.id)
            AND p.status NOT IN ('failed','closed'))`
}

export function unresolvedUnpaidStop(order:'o'|'ordering'): string {
  return `EXISTS(SELECT 1 FROM mbox.item_after_sales_cases pending_stop
          WHERE pending_stop.tenant_id=${order}.tenant_id AND pending_stop.store_id=${order}.store_id AND pending_stop.order_id=${order}.id
            AND COALESCE(pending_stop.resolved_kind,pending_stop.kind)='unpaid_stop'
            AND NOT EXISTS(SELECT 1 FROM mbox.item_receivable_adjustment_facts adjustment
              WHERE adjustment.tenant_id=pending_stop.tenant_id AND adjustment.store_id=pending_stop.store_id AND adjustment.case_id=pending_stop.id)
            AND EXISTS(SELECT 1 FROM mbox.order_item_quantity_units unit
              WHERE unit.tenant_id=pending_stop.tenant_id AND unit.store_id=pending_stop.store_id
                AND (unit.held_by_case_id=pending_stop.id OR unit.stopped_by_case_id=pending_stop.id)))`
}
