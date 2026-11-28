BEGIN;

-- Identity merges and channel administration retain the exclusive store guard.
-- Scans and movement-history reads share the position gate. Only changes of
-- table position need it exclusively; checkout pins its own session and visit.
CREATE FUNCTION mbox.lock_table_position_changes(writing boolean) RETURNS void
LANGUAGE plpgsql STRICT SET search_path=pg_catalog,mbox AS $$
DECLARE
  scope_key text := mbox.current_tenant_id()::text || ':' || mbox.current_store_id()::text;
  position_key bigint := hashtextextended('table-position-change:' || scope_key, 0);
BEGIN
  IF scope_key IS NULL THEN RAISE EXCEPTION 'Table position requires a store scope' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('table-customer-movement:' || scope_key, 0));
  IF writing THEN
    PERFORM pg_advisory_xact_lock(position_key);
  ELSE
    PERFORM pg_advisory_xact_lock_shared(position_key);
  END IF;
END $$;
REVOKE ALL ON FUNCTION mbox.lock_table_position_changes(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.lock_table_position_changes(boolean) TO mbox_runtime;

-- Preserve the deployed movement function, including previous amendments and
-- its security/permission checks. Guard both the HTTP and direct SQL entries.
DO $migration$
DECLARE
  definition text;
  old_guard text := $old$PERFORM pg_advisory_xact_lock(hashtextextended(
    'table-customer-movement:'||tenant_id_value::text||':'||store_id_value::text,0
  ));$old$;
  after_sessions text := '  SELECT * INTO source_session FROM mbox.table_sessions session';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
    WHERE p.pronamespace='mbox'::regnamespace AND p.proname='execute_table_customer_movement' AND p.pronargs=15;
  IF (length(definition)-length(replace(definition,old_guard,''))) <> length(old_guard)
    OR (length(definition)-length(replace(definition,after_sessions,''))) <> length(after_sessions) THEN
    RAISE EXCEPTION 'Unexpected predecessor for table movement locking';
  END IF;
  definition := replace(definition,old_guard,'PERFORM mbox.lock_table_position_changes(true);');
  -- Split tables may share a channel cap. Follow checkout lock order: session,
  -- then visit. A checkout on a sibling table must see a consistent party.
  definition := replace(definition,after_sessions,$visit$  PERFORM v.id
  FROM mbox.channel_visits v JOIN mbox.channel_visit_tables t
    ON (t.tenant_id,t.store_id,t.visit_id)=(v.tenant_id,v.store_id,v.id)
  WHERE t.tenant_id=tenant_id_value AND t.store_id=store_id_value
    AND t.table_session_id=ANY(ARRAY[requested_source_table_session_id,requested_target_table_session_id])
    AND t.detached_at IS NULL AND v.closed_at IS NULL
  ORDER BY v.id FOR UPDATE OF v;
$visit$ || after_sessions);
  EXECUTE definition;
END $migration$;
UPDATE mbox.normalized_schema_metadata SET schema_version='385',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
