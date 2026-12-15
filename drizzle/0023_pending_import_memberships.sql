ALTER TABLE memberships ADD COLUMN awaiting_invitation boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE memberships AS member
SET awaiting_invitation = true, active = false
FROM people_audit AS audit
WHERE audit.company_id = member.company_id
  AND audit.target_user_id = member.user_id
  AND audit.action = 'person.awaiting_invitation';
--> statement-breakpoint
ALTER TABLE memberships ADD CONSTRAINT memberships_pending_inactive
  CHECK (NOT (active AND awaiting_invitation));
