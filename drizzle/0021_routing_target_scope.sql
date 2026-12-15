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
WITH eligible_staff AS (
  SELECT m.company_id, m.user_id FROM "memberships" m JOIN "users" u ON u.id = m.user_id
  WHERE m.active AND u.active AND m.role IN ('admin', 'it_manager', 'technician')
), scoped_targets AS (
  SELECT r.id, staff.user_id AS assignee_id, g.id AS group_id
  FROM "routing_rules" r
  LEFT JOIN eligible_staff staff ON staff.company_id = r.company_id AND staff.user_id = r.target_assignee_id
  LEFT JOIN "groups" g ON g.company_id = r.company_id AND g.id = r.target_group_id
)
UPDATE "routing_rules" AS r
SET "target_assignee_id" = target.assignee_id,
    "target_group_id" = target.group_id,
    "active" = r.active AND (target.assignee_id IS NOT NULL OR target.group_id IS NOT NULL)
FROM scoped_targets target
WHERE r.id = target.id AND (r.target_assignee_id IS DISTINCT FROM target.assignee_id
  OR r.target_group_id IS DISTINCT FROM target.group_id);
--> statement-breakpoint
ALTER TABLE "routing_rules" VALIDATE CONSTRAINT "routing_rules_company_group_fk";
--> statement-breakpoint
ALTER TABLE "routing_rules" VALIDATE CONSTRAINT "routing_rules_company_assignee_fk";
