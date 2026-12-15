CREATE INDEX people_audit_target_action_company_idx
  ON people_audit (target_user_id, action, company_id);
--> statement-breakpoint
UPDATE memberships AS member
SET active = false
WHERE member.active
  AND EXISTS (
    SELECT 1 FROM people_audit AS audit
    WHERE audit.target_user_id = member.user_id
      AND audit.company_id = member.company_id
      AND audit.action = 'person.awaiting_invitation'
  );
