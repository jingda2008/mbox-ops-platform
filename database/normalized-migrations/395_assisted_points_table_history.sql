BEGIN;
SET LOCAL lock_timeout='3s';
CREATE INDEX assisted_points_table_history ON mbox.assisted_points_proposals
  (tenant_id, store_id, table_session_id, created_at DESC);
UPDATE mbox.normalized_schema_metadata SET schema_version='395',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
