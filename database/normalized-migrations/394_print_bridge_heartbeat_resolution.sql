BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

-- A recovered bridge has its own heartbeat evidence. Ticket and paper
-- incidents still need an employee to claim them before resolution.
ALTER TABLE mbox.print_incidents
  DROP CONSTRAINT print_incidents_check1,
  ADD CONSTRAINT print_incidents_claim_state_check CHECK (
    (status='open')=(claimed_by IS NULL)
    OR (status='resolved' AND job_id IS NULL AND kind='bridge_offline'
        AND resolution IS NOT DISTINCT FROM 'device_restored')
  );

UPDATE mbox.normalized_schema_metadata SET schema_version='394',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
