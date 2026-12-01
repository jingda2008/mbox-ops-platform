BEGIN;
CREATE TABLE mbox.finance_manual_projects (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('income','cost')), name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 64),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id,store_id,id), UNIQUE (tenant_id,store_id,kind,name),
  FOREIGN KEY (tenant_id,store_id) REFERENCES mbox.stores(tenant_id,id)
);
CREATE TABLE mbox.finance_manual_entries (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), project_id uuid NOT NULL,
  business_date date NOT NULL, amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  note text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,project_id) REFERENCES mbox.finance_manual_projects(tenant_id,store_id,id)
);
CREATE INDEX finance_manual_entries_period ON mbox.finance_manual_entries(tenant_id,store_id,business_date);
ALTER TABLE mbox.finance_manual_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.finance_manual_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON mbox.finance_manual_projects USING (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
ALTER TABLE mbox.finance_manual_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.finance_manual_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON mbox.finance_manual_entries USING (tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
GRANT SELECT,INSERT,UPDATE(active) ON mbox.finance_manual_projects TO mbox_runtime;
GRANT SELECT,INSERT ON mbox.finance_manual_entries TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='388',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
