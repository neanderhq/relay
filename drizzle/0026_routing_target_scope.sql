LOCK TABLE routing_rules IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
WITH scoped_targets AS (
  SELECT rule.id, staff.user_id AS assignee_id, target_group.id AS group_id
  FROM routing_rules rule
  LEFT JOIN (
    SELECT member.user_id, member.company_id
    FROM memberships member JOIN users account ON account.id = member.user_id
    WHERE member.active AND account.active AND member.role IN ('admin', 'it_manager', 'technician')
  ) staff ON staff.company_id = rule.company_id AND staff.user_id = rule.target_assignee_id
  LEFT JOIN groups target_group ON target_group.company_id = rule.company_id AND target_group.id = rule.target_group_id
)
UPDATE routing_rules AS rule
SET target_assignee_id = scoped_targets.assignee_id,
    target_group_id = scoped_targets.group_id,
    active = rule.active AND (scoped_targets.assignee_id IS NOT NULL OR scoped_targets.group_id IS NOT NULL)
FROM scoped_targets
WHERE rule.id = scoped_targets.id
  AND (rule.target_assignee_id IS DISTINCT FROM scoped_targets.assignee_id
    OR rule.target_group_id IS DISTINCT FROM scoped_targets.group_id);
--> statement-breakpoint
CREATE UNIQUE INDEX groups_company_id_id_idx ON groups (company_id, id);
--> statement-breakpoint
ALTER TABLE routing_rules
  ADD CONSTRAINT routing_rules_company_group_fk FOREIGN KEY (company_id, target_group_id)
    REFERENCES groups (company_id, id) ON DELETE SET NULL (target_group_id),
  ADD CONSTRAINT routing_rules_company_assignee_fk FOREIGN KEY (target_assignee_id, company_id)
    REFERENCES memberships (user_id, company_id) ON DELETE SET NULL (target_assignee_id);
