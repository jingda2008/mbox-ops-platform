BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

ALTER TABLE mbox.public_reservation_policies
  ADD COLUMN staff_configured_advance_days boolean NOT NULL DEFAULT false;

CREATE FUNCTION mbox.set_reservation_advance_days(
  p_employee_id uuid, p_expected_version integer, p_max_advance_days integer
) RETURNS TABLE(version integer, max_advance_days integer, previous_days integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mbox AS $$
DECLARE
  tenant_scope uuid := mbox.current_tenant_id();
  store_scope uuid := mbox.current_store_id();
  current_policy mbox.public_reservation_policies%ROWTYPE;
BEGIN
  IF NOT COALESCE(mbox.employee_has_effective_permission(
    tenant_scope,store_scope,p_employee_id,'reservation.config.manage'
  ),false) THEN
    RAISE EXCEPTION 'reservation policy permission is required' USING ERRCODE='42501';
  END IF;
  IF p_max_advance_days IS NULL OR p_max_advance_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'reservation window must be between 1 and 365 days' USING ERRCODE='22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('reservation-policy:'||tenant_scope::text||':'||store_scope::text,0));
  SELECT policy.* INTO current_policy
  FROM mbox.public_reservation_policies AS policy
  WHERE (policy.tenant_id,policy.store_id)=(tenant_scope,store_scope);
  IF NOT FOUND OR current_policy.policy_version IS DISTINCT FROM p_expected_version THEN
    RETURN;
  END IF;
  IF current_policy.max_advance_days=p_max_advance_days THEN
    RETURN QUERY SELECT current_policy.policy_version,current_policy.max_advance_days,current_policy.max_advance_days;
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE mbox.public_reservation_policies AS policy
     SET max_advance_days=p_max_advance_days, staff_configured_advance_days=true
   WHERE (policy.tenant_id,policy.store_id)=(tenant_scope,store_scope)
   RETURNING policy.policy_version,policy.max_advance_days,current_policy.max_advance_days;
END $$;

REVOKE ALL ON FUNCTION mbox.set_reservation_advance_days(uuid,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.set_reservation_advance_days(uuid,integer,integer) TO mbox_runtime;

COMMENT ON COLUMN mbox.public_reservation_policies.staff_configured_advance_days IS
  'Retain the staff-configured booking horizon when applying versioned store defaults.';

UPDATE mbox.normalized_schema_metadata SET schema_version='391',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
