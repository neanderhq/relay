ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'cancelled';
ALTER TABLE tickets ADD COLUMN group_id uuid REFERENCES groups(id), ADD COLUMN resolution text, ADD COLUMN cancellation_reason text;
CREATE INDEX tickets_company_group_idx ON tickets(company_id,group_id);
CREATE TABLE ticket_views (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, name text NOT NULL, filters jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,user_id,name));
