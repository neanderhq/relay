CREATE UNIQUE INDEX "groups_company_id_id_idx" ON "groups" ("company_id", "id");
--> statement-breakpoint
ALTER TABLE "routing_rules"
  ADD CONSTRAINT "routing_rules_company_group_fk"
    FOREIGN KEY ("company_id", "target_group_id") REFERENCES "groups" ("company_id", "id")
    ON DELETE SET NULL ("target_group_id") NOT VALID,
  ADD CONSTRAINT "routing_rules_company_assignee_fk"
    FOREIGN KEY ("target_assignee_id", "company_id") REFERENCES "memberships" ("user_id", "company_id")
    ON DELETE SET NULL ("target_assignee_id") NOT VALID;
--> statement-breakpoint
WITH invalid_targets AS (
  SELECT rule.id,
    rule.target_assignee_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "memberships" AS member JOIN "users" AS account ON account.id = member.user_id
      WHERE member.user_id = rule.target_assignee_id AND member.company_id = rule.company_id
        AND member.active AND account.active AND member.role IN ('admin', 'it_manager', 'technician')
    ) AS invalid_assignee,
    rule.target_group_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "groups" AS target WHERE target.id = rule.target_group_id AND target.company_id = rule.company_id
    ) AS invalid_group
  FROM "routing_rules" AS rule
)
UPDATE "routing_rules" AS rule
SET "target_assignee_id" = CASE WHEN invalid.invalid_assignee THEN NULL ELSE rule.target_assignee_id END,
    "target_group_id" = CASE WHEN invalid.invalid_group THEN NULL ELSE rule.target_group_id END,
    "active" = rule.active AND (
      (rule.target_assignee_id IS NOT NULL AND NOT invalid.invalid_assignee)
      OR (rule.target_group_id IS NOT NULL AND NOT invalid.invalid_group)
    )
FROM invalid_targets AS invalid
WHERE rule.id = invalid.id AND (invalid.invalid_assignee OR invalid.invalid_group);
--> statement-breakpoint
ALTER TABLE "routing_rules" VALIDATE CONSTRAINT "routing_rules_company_group_fk";
--> statement-breakpoint
ALTER TABLE "routing_rules" VALIDATE CONSTRAINT "routing_rules_company_assignee_fk";
