BEGIN;
ALTER TABLE mbox.menu_categories ADD COLUMN button_labels jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(button_labels)='object');
CREATE TABLE mbox.wechat_order_samples (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  batch_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  version text NOT NULL,
  environment text NOT NULL,
  samples jsonb NOT NULL CHECK (jsonb_typeof(samples)='array' AND jsonb_array_length(samples) BETWEEN 1 AND 32),
  PRIMARY KEY(tenant_id,store_id,batch_id),
  FOREIGN KEY(tenant_id,store_id) REFERENCES mbox.stores(tenant_id,id)
);
CREATE INDEX wechat_order_samples_period ON mbox.wechat_order_samples(tenant_id,store_id,received_at);
ALTER TABLE mbox.wechat_order_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.wechat_order_samples FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_store_isolation ON mbox.wechat_order_samples USING (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id()) WITH CHECK (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
GRANT SELECT,INSERT,DELETE ON mbox.wechat_order_samples TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='392',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
