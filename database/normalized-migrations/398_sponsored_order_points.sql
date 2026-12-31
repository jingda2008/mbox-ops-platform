BEGIN;
SET LOCAL lock_timeout='3s';
-- The submitter role is a snapshot. A later promotion must never broaden review of an older request.
ALTER TABLE mbox.loyalty_manual_requests ADD COLUMN owner_cashier_review boolean NOT NULL DEFAULT false
  CHECK(NOT owner_cashier_review OR abs(points_delta) BETWEEN 501 AND 1000000);
-- Existing store only. New stores opt in through their versioned permission configuration.
INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category,description)
 SELECT s.tenant_id,s.id,p.code,p.name,'finance',p.description
 FROM mbox.stores s JOIN mbox.tenants t ON t.id=s.tenant_id
 CROSS JOIN (VALUES
   ('loyalty.owner.review','复核老板大额积分申请','收银复核老板发起的单笔 501 至 100 万分人工调整'),
   ('loyalty.sponsor.authorize','登记会员代付','当面核实、登记及停止本次跨桌代付')
 ) p(code,name,description)
 WHERE s.code='mbox-lujiazui' AND t.code='superhigh' ON CONFLICT DO NOTHING;
INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
 SELECT r.tenant_id,r.store_id,r.id,p.id FROM mbox.roles r JOIN mbox.staff_permission_definitions p USING(tenant_id,store_id)
 JOIN mbox.stores s ON s.id=r.store_id AND s.tenant_id=r.tenant_id JOIN mbox.tenants t ON t.id=s.tenant_id
 WHERE s.code='mbox-lujiazui' AND t.code='superhigh' AND
  ((r.code='CASHIER' AND p.code='loyalty.owner.review') OR
   (r.code IN ('OWNER','MANAGER','CASHIER') AND p.code='loyalty.sponsor.authorize')) ON CONFLICT DO NOTHING;

CREATE TABLE mbox.points_sponsorships(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,store_id uuid NOT NULL,
 customer_id uuid NOT NULL,membership_id uuid NOT NULL,authorized_by uuid NOT NULL,
 cap integer NOT NULL CHECK(cap>0),who text NOT NULL CHECK(length(trim(who)) BETWEEN 1 AND 80),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,
 revoked_at timestamptz,revoked_by uuid,
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL)),UNIQUE(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,customer_id) REFERENCES mbox.customers(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,membership_id) REFERENCES mbox.customer_memberships(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,authorized_by) REFERENCES mbox.employees(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,revoked_by) REFERENCES mbox.employees(tenant_id,store_id,id)
);
CREATE TABLE mbox.points_sponsorship_tables(
 tenant_id uuid NOT NULL,store_id uuid NOT NULL,sponsor_id uuid NOT NULL,table_session_id uuid NOT NULL,
 location_version bigint NOT NULL,table_code text NOT NULL,home boolean NOT NULL,
 PRIMARY KEY(tenant_id,store_id,sponsor_id,table_session_id),
 FOREIGN KEY(tenant_id,store_id,sponsor_id) REFERENCES mbox.points_sponsorships(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,table_session_id) REFERENCES mbox.table_sessions(tenant_id,store_id,id)
);
CREATE INDEX points_sponsored_sessions ON mbox.points_sponsorship_tables(tenant_id,store_id,table_session_id);
CREATE TABLE mbox.sponsored_orders(
 tenant_id uuid NOT NULL,store_id uuid NOT NULL,sponsor_id uuid NOT NULL,table_session_id uuid NOT NULL,
 order_id uuid NOT NULL,request_id uuid NOT NULL,PRIMARY KEY(tenant_id,store_id,order_id),UNIQUE(request_id),
 FOREIGN KEY(tenant_id,store_id,sponsor_id,table_session_id) REFERENCES mbox.points_sponsorship_tables(tenant_id,store_id,sponsor_id,table_session_id),
 FOREIGN KEY(tenant_id,store_id,order_id) REFERENCES mbox.orders(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,request_id) REFERENCES mbox.tab_points_requests(tenant_id,store_id,id)
);
CREATE INDEX sponsored_order_member ON mbox.tab_points_requests(tenant_id,store_id,customer_id,order_id) WHERE state='applied';
CREATE INDEX sponsored_order_cap ON mbox.sponsored_orders(tenant_id,store_id,sponsor_id);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['points_sponsorships','points_sponsorship_tables','sponsored_orders'] LOOP
  EXECUTE format('ALTER TABLE mbox.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE mbox.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY scoped ON mbox.%I USING(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id()) WITH CHECK(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id())',t);
  EXECUTE format('GRANT SELECT,INSERT ON mbox.%I TO mbox_runtime',t);
 END LOOP;
END $$;
GRANT UPDATE(revoked_at,revoked_by) ON mbox.points_sponsorships TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='398',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
