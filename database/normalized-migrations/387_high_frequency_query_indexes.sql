BEGIN;

-- The staff history probe must be able to stop after its first 51 orders.
CREATE INDEX orders_store_history_page_idx
  ON mbox.orders (tenant_id, store_id, created_at DESC, id DESC)
  WHERE status <> 'draft';

-- A customer's order history spans table sessions and includes cancellations.
CREATE INDEX orders_customer_history_page_idx
  ON mbox.orders (tenant_id, store_id, created_by_customer_id, created_at DESC, id DESC)
  WHERE created_by_customer_id IS NOT NULL AND status <> 'draft';

-- Draft receipts take priority in both the inventory dashboard and receipt search.
CREATE INDEX purchase_receipts_page_idx
  ON mbox.purchase_receipts (tenant_id, store_id, (CASE WHEN status='draft' THEN 0 ELSE 1 END), created_at DESC, id DESC);

COMMIT;
