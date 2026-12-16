BEGIN;
SET LOCAL lock_timeout='3s';

-- The latest round is the only target of the store's printed Mini Code.
CREATE TABLE mbox.scan_points_rounds (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  round_no integer NOT NULL CHECK (round_no>0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 60),
  enabled boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  valid_days integer CHECK (valid_days BETWEEN 1 AND 3650),
  expires_at timestamptz,
  points integer NOT NULL CHECK (points BETWEEN 1 AND 100000),
  claim_limit integer NOT NULL CHECK (claim_limit BETWEEN 1 AND 1000000),
  claimed integer NOT NULL DEFAULT 0 CHECK (claimed BETWEEN 0 AND claim_limit),
  issued bigint NOT NULL DEFAULT 0 CHECK (issued >= 0),
  updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,store_id,id),
  UNIQUE (tenant_id,store_id,round_no),
  FOREIGN KEY (tenant_id,store_id,updated_by) REFERENCES mbox.employees(tenant_id,store_id,id),
  CHECK (starts_at < ends_at),
  CHECK ((valid_days IS NULL) <> (expires_at IS NULL)),
  CHECK (expires_at IS NULL OR expires_at >= ends_at)
);

CREATE TABLE mbox.scan_points_claims (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL,
  round_id uuid NOT NULL, revision integer NOT NULL,
  customer_id uuid NOT NULL, membership_id uuid NOT NULL,
  ledger_id uuid NOT NULL, claimed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  points integer NOT NULL CHECK (points BETWEEN 1 AND 100000),
  credited integer NOT NULL CHECK (credited BETWEEN 0 AND points),
  PRIMARY KEY (tenant_id,store_id,round_id,membership_id),
  UNIQUE (tenant_id,store_id,round_id,customer_id),
  UNIQUE (tenant_id,store_id,ledger_id),
  FOREIGN KEY (tenant_id,store_id,round_id) REFERENCES mbox.scan_points_rounds(tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,membership_id) REFERENCES mbox.customer_memberships(tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,customer_id) REFERENCES mbox.customers(tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,ledger_id) REFERENCES mbox.loyalty_point_ledger(tenant_id,store_id,id),
  CHECK (expires_at>claimed_at)
);
CREATE TABLE mbox.scan_points_requests (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  change jsonb NOT NULL CHECK (jsonb_typeof(change)='object'),
  proposed_by uuid NOT NULL, proposed_as text NOT NULL CHECK (proposed_as IN ('ADMIN','OWNER')),
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision text CHECK (decision IN ('approved','dismissed')),
  decided_by uuid, decided_as text CHECK (decided_as IN ('ADMIN','OWNER')), decided_at timestamptz,
  PRIMARY KEY (tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,proposed_by) REFERENCES mbox.employees(tenant_id,store_id,id),
  FOREIGN KEY (tenant_id,store_id,decided_by) REFERENCES mbox.employees(tenant_id,store_id,id),
  CHECK (num_nonnulls(decision,decided_by,decided_as,decided_at) IN (0,4)),
  CHECK (decision IS DISTINCT FROM 'approved' OR (decided_by<>proposed_by AND decided_as<>proposed_as))
);
CREATE UNIQUE INDEX scan_points_one_pending ON mbox.scan_points_requests(tenant_id,store_id) WHERE decision IS NULL;
GRANT SELECT,INSERT,UPDATE(decision,decided_by,decided_as,decided_at) ON mbox.scan_points_requests TO mbox_runtime;
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['scan_points_rounds','scan_points_claims','scan_points_requests'] LOOP
    EXECUTE format('ALTER TABLE mbox.%I ENABLE ROW LEVEL SECURITY',tbl);
    EXECUTE format('ALTER TABLE mbox.%I FORCE ROW LEVEL SECURITY',tbl);
    EXECUTE format('CREATE POLICY scoped ON mbox.%I USING(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id()) WITH CHECK(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id())',tbl);
  END LOOP;
END $$;
GRANT SELECT,INSERT ON mbox.scan_points_rounds,mbox.scan_points_claims TO mbox_runtime;
GRANT UPDATE (claimed,issued,revision,points,title,enabled,starts_at,ends_at,valid_days,expires_at,claim_limit,updated_by,updated_at) ON mbox.scan_points_rounds TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='397',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
