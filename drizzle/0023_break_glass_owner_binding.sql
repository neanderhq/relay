ALTER TABLE companies ADD COLUMN recovery_owner_version integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE recovery_tokens
  ADD COLUMN break_glass_company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
  ADD COLUMN break_glass_owner_version integer;
--> statement-breakpoint
CREATE FUNCTION advance_recovery_owner_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.recovery_owner_version := OLD.recovery_owner_version + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER companies_advance_recovery_owner_version
BEFORE UPDATE OF owner_email ON companies
FOR EACH ROW WHEN (OLD.owner_email IS DISTINCT FROM NEW.owner_email)
EXECUTE FUNCTION advance_recovery_owner_version();
--> statement-breakpoint
-- Expire existing administrator grants while their audit records are available.
UPDATE recovery_tokens AS token
SET used_at = now()
FROM people_audit AS audit
WHERE token.used_at IS NULL
  AND audit.action = 'recovery.break_glass_requested'
  AND audit.details->>'recoveryTokenId' = token.id::text;
