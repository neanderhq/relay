ALTER TABLE memberships ADD COLUMN awaiting_invitation boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE memberships AS member
SET awaiting_invitation = true, active = false
WHERE EXISTS (
  SELECT 1 FROM people_audit AS audit
  WHERE audit.company_id = member.company_id
    AND audit.target_user_id = member.user_id
    AND audit.action = 'person.awaiting_invitation'
);
--> statement-breakpoint
ALTER TABLE memberships ADD CONSTRAINT memberships_awaiting_invitation_inactive
  CHECK (NOT (active AND awaiting_invitation));
--> statement-breakpoint
UPDATE recovery_tokens AS recovery
SET used_at = now()
WHERE recovery.used_at IS NULL AND EXISTS (
  SELECT 1 FROM memberships AS pending
  WHERE pending.user_id = recovery.user_id AND pending.awaiting_invitation
    AND (recovery.break_glass_company_id = pending.company_id OR (
      recovery.break_glass_company_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM memberships AS enrolled
        WHERE enrolled.user_id = pending.user_id AND enrolled.active
      )
    ))
);
--> statement-breakpoint
UPDATE sessions AS existing_session
SET revoked_at = now()
WHERE existing_session.revoked_at IS NULL AND EXISTS (
  SELECT 1 FROM memberships AS pending
  WHERE pending.user_id = existing_session.user_id AND pending.awaiting_invitation
    AND NOT EXISTS (
      SELECT 1 FROM memberships AS enrolled
      WHERE enrolled.user_id = pending.user_id AND enrolled.active
    )
);
