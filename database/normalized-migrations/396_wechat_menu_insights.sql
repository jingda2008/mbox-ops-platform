BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE mbox.wechat_menu_events (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  visitor bytea NOT NULL CHECK (octet_length(visitor)=32),
  batch_id text NOT NULL CHECK (length(batch_id) BETWEEN 12 AND 64),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 32),
  occurred_at timestamptz NOT NULL,
  business_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('tap','shortcut','view','detail','add','ticket_view','ticket_detail')),
  category_code text NOT NULL,
  parent_code text,
  product_id uuid,
  offer_id uuid,
  CHECK ((kind IN ('view','detail','add'))=(product_id IS NOT NULL)),
  CHECK ((kind IN ('ticket_view','ticket_detail'))=(offer_id IS NOT NULL)),
  PRIMARY KEY (tenant_id,store_id,visitor,batch_id,position),
  FOREIGN KEY (tenant_id,store_id) REFERENCES mbox.stores(tenant_id,id)
);
CREATE INDEX wechat_menu_period ON mbox.wechat_menu_events(tenant_id,store_id,business_date);
ALTER TABLE mbox.wechat_menu_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.wechat_menu_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_store_isolation ON mbox.wechat_menu_events
  USING (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id())
  WITH CHECK (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
GRANT SELECT,INSERT,DELETE ON mbox.wechat_menu_events TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='396',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
