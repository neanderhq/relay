ALTER TABLE "changes" ADD COLUMN "approval_version" integer;
--> statement-breakpoint
-- The old writer used the same transaction timestamp for the audit event and
-- its queued notices. Match those writes, then use the event-key version for
-- ordering because transactions can start before they acquire the change lock.
-- An unmatched event may have started a cycle with no recipients. In that case
-- the worker retains its exact-version check for pending legacy notices.
WITH pending_changes AS (
  SELECT id, company_id, version FROM changes WHERE status = 'pending_approval'
), approval_events AS (
  SELECT a.change_id, a.created_at, count(*) AS events
  FROM change_audit a
  JOIN pending_changes c ON c.id = a.change_id AND c.company_id = a.company_id
  WHERE a.action = 'change.material_edit'
     OR (a.action = 'change.updated' AND a.details->>'status' = 'pending_approval')
  GROUP BY a.change_id, a.created_at
), queued_versions AS (
  SELECT c.id AS change_id, j.created_at,
    substring(j.event_key FROM '^change-approval:[0-9a-f-]{36}:([1-9][0-9]{0,9}):[0-9a-f-]{36}$')::bigint AS version
  FROM pending_changes c
  JOIN delivery_jobs j ON j.company_id = c.company_id AND j.kind = 'change_approval'
    AND split_part(j.event_key, ':', 2) = c.id::text
), queued_cycles AS (
  SELECT change_id, created_at, min(version) AS version, count(DISTINCT version) AS versions
  FROM queued_versions
  GROUP BY change_id, created_at
), proven_cycles AS (
  SELECT change_id, max(version) AS version
  FROM approval_events FULL JOIN queued_cycles USING (change_id, created_at)
  GROUP BY change_id
  HAVING bool_and(coalesce(events = 1 AND versions = 1, false))
    AND count(*) = count(DISTINCT version)
)
UPDATE changes c SET approval_version = p.version::integer
FROM proven_cycles p
WHERE c.id = p.change_id AND p.version <= c.version;
