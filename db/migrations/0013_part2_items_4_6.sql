ALTER TABLE ticket_sla_snapshots
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN response_breached_at timestamptz,
  ADD COLUMN resolution_breached_at timestamptz,
  ADD COLUMN paused boolean NOT NULL DEFAULT false,
  ADD COLUMN cycle integer NOT NULL DEFAULT 1;

UPDATE ticket_sla_snapshots SET
  response_breached_at = CASE WHEN response_breached THEN updated_at ELSE NULL END,
  resolution_breached_at = CASE WHEN resolution_breached THEN updated_at ELSE NULL END,
  resolved_at = CASE WHEN (SELECT status FROM tickets WHERE tickets.id = ticket_sla_snapshots.ticket_id) IN ('resolved','closed','cancelled') THEN updated_at ELSE NULL END,
  paused = CASE WHEN (SELECT status FROM tickets WHERE tickets.id = ticket_sla_snapshots.ticket_id) IN ('pending','resolved','closed','cancelled') THEN true ELSE false END,
  cycle = reopen_count + 1;

CREATE TABLE asset_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  sha256 text NOT NULL,
  rows jsonb NOT NULL,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT asset_imports_company_key_idx UNIQUE (company_id, idempotency_key)
);
