-- Quarantine rows that still carry the previous restore marker.
UPDATE delivery_jobs
SET status = 'restored',
    payload = '',
    managed_request = NULL,
    managed_claim = NULL,
    managed_receipt_seen = false,
    next_at = TIMESTAMPTZ '9999-12-31T00:00:00Z',
    last_error = 'Restored delivery history. Sending requires a new delivery.'
WHERE status = 'uncertain'
  AND last_error = 'Restored queue item requires review before delivery';
