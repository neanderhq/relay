-- A restore creates a new company and preserves the imported jobs' creation times.
-- The worker can change their status and error, so also use the restore audit time.
UPDATE delivery_jobs AS job
SET status = 'restored',
    payload = '',
    managed_request = NULL,
    managed_claim = NULL,
    managed_receipt_seen = false,
    next_at = TIMESTAMPTZ '9999-12-31T00:00:00Z',
    last_error = 'Restored delivery history. Sending requires a new delivery.'
WHERE (job.status = 'uncertain'
       AND job.last_error = 'Restored queue item requires review before delivery')
   OR EXISTS (
     SELECT 1
     FROM people_audit AS audit
     WHERE audit.company_id = job.company_id
       AND audit.action = 'recovery.restored'
       AND job.created_at <= audit.created_at
   );
