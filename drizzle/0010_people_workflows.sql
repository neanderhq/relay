ALTER TABLE groups ADD COLUMN sensitive boolean NOT NULL DEFAULT false;
ALTER TABLE memberships ADD COLUMN manager_id uuid REFERENCES users(id);
CREATE TABLE employee_imports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
 actor_user_id uuid NOT NULL REFERENCES users(id), idempotency_key text NOT NULL, sha256 text NOT NULL, rows jsonb NOT NULL,
 applied_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,idempotency_key)
);
CREATE TABLE delivery_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
 kind text NOT NULL, event_key text NOT NULL, payload text NOT NULL, status text NOT NULL DEFAULT 'pending',
 attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(), last_error text, provider_id text,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,event_key)
);
CREATE TABLE delivery_attempts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid NOT NULL REFERENCES delivery_jobs(id) ON DELETE CASCADE, status text NOT NULL, detail text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
