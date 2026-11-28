BEGIN;
SET LOCAL lock_timeout='3s';

-- Assign historical numbers once in sale order. The DDL lock serializes the
-- backfill with new sales until the identity sequence is ready.
ALTER TABLE mbox.table_tickets ADD COLUMN ticket_serial integer;
WITH numbered AS (
  SELECT id,row_number() OVER (ORDER BY paid_at,registration_id,ordinal) AS serial
  FROM mbox.table_tickets
)
UPDATE mbox.table_tickets t SET ticket_serial=numbered.serial FROM numbered WHERE t.id=numbered.id;
ALTER TABLE mbox.table_tickets ALTER COLUMN ticket_serial SET NOT NULL;
ALTER TABLE mbox.table_tickets ALTER COLUMN ticket_serial ADD GENERATED ALWAYS AS IDENTITY
  (MAXVALUE 25999974 NO CYCLE);
SELECT setval(pg_get_serial_sequence('mbox.table_tickets','ticket_serial'),
              coalesce(max(ticket_serial),1),count(*)>0) FROM mbox.table_tickets;

ALTER TABLE mbox.table_tickets
  ADD CONSTRAINT ticket_serial_in_range CHECK (ticket_serial BETWEEN 1 AND 25999974),
  ADD COLUMN ticket_no text GENERATED ALWAYS AS
    (chr(65+(ticket_serial-1)/999999)||lpad(((ticket_serial-1)%999999+1)::text,6,'0')) STORED NOT NULL,
  ADD CONSTRAINT table_tickets_ticket_no_key UNIQUE(ticket_no);
CREATE TRIGGER protect_issued_ticket_serial BEFORE UPDATE OF ticket_serial ON mbox.table_tickets
  FOR EACH ROW EXECUTE FUNCTION mbox.reject_row_change();

UPDATE mbox.normalized_schema_metadata SET schema_version='381',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
