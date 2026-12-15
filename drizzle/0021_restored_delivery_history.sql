-- Older restores kept the original job creation time. A worker may have replaced
-- the old restore marker, so also use the destination company's restore audit.
-- Accepted provider IDs still identify inbound replies to the original ticket.
UPDATE delivery_jobs AS job
SET status = CASE WHEN job.status = 'accepted' THEN 'accepted' ELSE 'restored' END,
    payload = '',
    managed_request = NULL,
    managed_claim = NULL,
    managed_receipt_seen = false,
    next_at = TIMESTAMPTZ '9999-12-31T00:00:00Z',
    last_error = 'Restored delivery history. Sending requires a new delivery.'
WHERE job.last_error = 'Restored queue item requires review before delivery'
   OR EXISTS (
     SELECT 1
     FROM people_audit AS audit
     WHERE audit.company_id = job.company_id
       AND audit.action = 'recovery.restored'
       AND job.created_at <= audit.created_at
   );
