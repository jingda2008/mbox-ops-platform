BEGIN;

CREATE TABLE mbox.guest_order_call_contacts (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
  encrypted_contact bytea NOT NULL, contact_hash char(64) NOT NULL, encryption_key_id text NOT NULL,
  consent_version text NOT NULL DEFAULT 'order-service-v1',
  consented_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,store_id,order_id),
  FOREIGN KEY (tenant_id,store_id,order_id) REFERENCES mbox.orders(tenant_id,store_id,id) ON DELETE CASCADE
);
ALTER TABLE mbox.guest_order_call_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.guest_order_call_contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON mbox.guest_order_call_contacts
  USING (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id())
  WITH CHECK (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
GRANT SELECT, INSERT, DELETE ON mbox.guest_order_call_contacts TO mbox_runtime;

UPDATE mbox.normalized_schema_metadata SET schema_version='386',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
