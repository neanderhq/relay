import { relations, sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const role = pgEnum('role', ['admin', 'it_manager', 'technician', 'requester', 'approver']);
export const ticketType = pgEnum('ticket_type', ['incident', 'service_request']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened', 'cancelled']);
export const ticketPriority = pgEnum('ticket_priority', ['p1', 'p2', 'p3', 'p4']);
export const messageVisibility = pgEnum('message_visibility', ['public', 'private']);
export const taskStatus = pgEnum('task_status', ['open', 'in_progress', 'completed', 'cancelled']);
export const ticketLinkType = pgEnum('ticket_link_type', ['related', 'duplicate']);
export const attachmentVisibility = pgEnum('attachment_visibility', ['public', 'private']);
export const catalogItemType = pgEnum('catalog_item_type', ['laptop', 'software', 'starter', 'leaver']);
export const catalogRequestStatus = pgEnum('catalog_request_status', ['pending_approval', 'approved', 'rejected', 'cancelled', 'in_fulfillment', 'fulfilled']);
export const approvalStage = pgEnum('approval_stage', ['manager', 'service_owner']);
export const approvalDecision = pgEnum('approval_decision', ['pending', 'approved', 'rejected']);
export const catalogTaskStatus = pgEnum('catalog_task_status', ['open', 'in_progress', 'completed', 'cancelled']);
export const slaEventStatus = pgEnum('sla_event_status', ['pending', 'processed', 'cancelled']);
export const assetType = pgEnum('asset_type', ['equipment', 'license']);
export const assetStatus = pgEnum('asset_status', ['in_stock', 'assigned', 'in_repair', 'retired', 'lost']);
export const problemStatus = pgEnum('problem_status', ['draft', 'open', 'known_error', 'resolved', 'closed']);
export const changeType = pgEnum('change_type', ['standard', 'normal', 'emergency']);
export const changeStatus = pgEnum('change_status', ['draft', 'pending_approval', 'approved', 'scheduled', 'implementing', 'completed', 'failed', 'rolled_back', 'cancelled']);
export const changeApprovalState = pgEnum('change_approval_state', ['pending', 'approved', 'rejected', 'invalidated']);

const id = () => uuid('id').defaultRandom().primaryKey();
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

export const companies = pgTable('companies', {
  id: id(), name: text('name').notNull(), slug: text('slug').notNull(), timezone: text('timezone').default('UTC').notNull(), ownerEmail: text('owner_email'), active: boolean('active').default(true).notNull(), createdAt: createdAt(),
  recoveryOwnerVersion: integer('recovery_owner_version').default(0).notNull(),
}, (t) => [uniqueIndex('companies_slug_idx').on(t.slug)]);

export const departments = pgTable('departments', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('departments_company_name_idx').on(t.companyId, t.name)]);
export const sites = pgTable('sites', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('sites_company_name_idx').on(t.companyId, t.name)]);
export const groups = pgTable('groups', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), sensitive: boolean('sensitive').default(false).notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('groups_company_name_idx').on(t.companyId, t.name)]);

export const users = pgTable('users', { id: id(), email: text('email').notNull(), name: text('name').notNull(), passwordHash: text('password_hash').notNull(), managedIdentity: text('managed_identity'), active: boolean('active').default(true).notNull(), passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).defaultNow().notNull(), createdAt: createdAt() }, (t) => [uniqueIndex('users_email_idx').on(t.email), uniqueIndex('users_managed_identity_idx').on(t.managedIdentity)]);
export const memberships = pgTable('memberships', { userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), role: role('role').notNull(), managerId: uuid('manager_id').references(() => users.id), departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }), siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }), groupId: uuid('group_id').references(() => groups.id, { onDelete: 'set null' }), active: boolean('active').default(true).notNull(), awaitingInvitation: boolean('awaiting_invitation').default(false).notNull(), invitationEnrollmentBlocked: boolean('invitation_enrollment_blocked').default(false).notNull() }, (t) => [
  primaryKey({ columns: [t.userId, t.companyId] }),
  check('memberships_awaiting_invitation_inactive', sql`NOT (${t.active} AND ${t.awaitingInvitation})`),
  check('memberships_blocked_enrollment_requires_invitation', sql`NOT ${t.invitationEnrollmentBlocked} OR ${t.awaitingInvitation}`),
]);

export const invitations = pgTable('invitations', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), email: text('email').notNull(), role: role('role').notNull(), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), usedAt: timestamp('used_at', { withTimezone: true }), invitedBy: uuid('invited_by').notNull().references(() => users.id), createdAt: createdAt() }, (t) => [uniqueIndex('invitations_token_hash_idx').on(t.tokenHash)]);
export const recoveryTokens = pgTable('recovery_tokens', {
  id: id(), userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), usedAt: timestamp('used_at', { withTimezone: true }), createdAt: createdAt(), passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
  breakGlassCompanyId: uuid('break_glass_company_id').references(() => companies.id, { onDelete: 'cascade' }),
  breakGlassOwnerVersion: integer('break_glass_owner_version'),
}, (t) => [uniqueIndex('recovery_token_hash_idx').on(t.tokenHash), index('recovery_tokens_user_created_idx').on(t.userId, t.createdAt)]);
export const sessions = pgTable('sessions', { id: id(), userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), revokedAt: timestamp('revoked_at', { withTimezone: true }), createdAt: createdAt() }, (t) => [uniqueIndex('sessions_token_hash_idx').on(t.tokenHash)]);
export const peopleAudit = pgTable('people_audit', {
  id: id(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  actorUserId: uuid('actor_user_id').notNull().references(() => users.id),
  targetUserId: uuid('target_user_id').references(() => users.id),
  action: text('action').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt(),
});

export const tickets = pgTable('tickets', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  type: ticketType('type').notNull(), subject: text('subject').notNull(), description: text('description').notNull(),
  requesterId: uuid('requester_id').notNull().references(() => users.id), assigneeId: uuid('assignee_id').references(() => users.id),
  impact: integer('impact').notNull(), urgency: integer('urgency').notNull(), priority: ticketPriority('priority').notNull(),
  groupId: uuid('group_id').references(() => groups.id), resolution: text('resolution'), cancellationReason: text('cancellation_reason'),
  status: ticketStatus('status').default('open').notNull(), majorIncidentId: uuid('major_incident_id'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }), closedAt: timestamp('closed_at', { withTimezone: true }), version: integer('version').default(1).notNull(),
  createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index('tickets_company_updated_idx').on(t.companyId, t.updatedAt)]);

export const ticketMessages = pgTable('ticket_messages', {
  id: id(), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
  authorUserId: uuid('author_user_id').notNull().references(() => users.id), visibility: messageVisibility('visibility').notNull(),
  body: text('body').notNull(), idempotencyKey: text('idempotency_key'), createdAt: createdAt(),
}, (t) => [uniqueIndex('ticket_messages_ticket_idempotency_idx').on(t.ticketId, t.idempotencyKey)]);

export const ticketTasks = pgTable('ticket_tasks', {
  id: id(), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), title: text('title').notNull(),
  status: taskStatus('status').default('open').notNull(), assigneeId: uuid('assignee_id').references(() => users.id), idempotencyKey: text('idempotency_key'), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('ticket_tasks_ticket_idempotency_idx').on(t.ticketId, t.idempotencyKey)]);

export const ticketLinks = pgTable('ticket_links', {
  id: id(), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), linkedTicketId: uuid('linked_ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), relation: ticketLinkType('relation').notNull(), createdBy: uuid('created_by').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [uniqueIndex('ticket_links_unique_idx').on(t.ticketId, t.linkedTicketId, t.relation)]);

export const ticketAttachments = pgTable('ticket_attachments', {
  id: id(), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), messageId: uuid('message_id').references(() => ticketMessages.id, { onDelete: 'set null' }), uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  filename: text('filename').notNull(), contentType: text('content_type').notNull(), byteSize: integer('byte_size').notNull(), storageKey: text('storage_key').notNull(), visibility: attachmentVisibility('visibility').notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('ticket_attachments_storage_key_idx').on(t.storageKey)]);

export const ticketAudit = pgTable('ticket_audit', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt(),
});

export const catalogForms = pgTable('catalog_forms', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  itemType: catalogItemType('item_type').notNull(), version: integer('version').notNull(), title: text('title').notNull(),
  serviceOwnerId: uuid('service_owner_id').references(() => users.id),
  requiresConfiguredOwner: boolean('requires_configured_owner').default(false).notNull(),
  schema: jsonb('schema').$type<Record<string, unknown>>().notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('catalog_forms_company_type_version_idx').on(t.companyId, t.itemType, t.version)]);

export const catalogRequests = pgTable('catalog_requests', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  formId: uuid('form_id').notNull().references(() => catalogForms.id), requesterId: uuid('requester_id').notNull().references(() => users.id),
  itemType: catalogItemType('item_type').notNull(), formVersion: integer('form_version').notNull(), formData: jsonb('form_data').$type<Record<string, unknown>>().notNull(),
  status: catalogRequestStatus('status').default('pending_approval').notNull(), ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
  cancellationReason: text('cancellation_reason'), revision: integer('revision').default(1).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index('catalog_requests_company_updated_idx').on(t.companyId, t.updatedAt)]);

export const catalogApprovals = pgTable('catalog_approvals', {
  id: id(), requestId: uuid('request_id').notNull().references(() => catalogRequests.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), stage: approvalStage('stage').notNull(), approverId: uuid('approver_id').references(() => users.id),
  decision: approvalDecision('decision').default('pending').notNull(), decisionBy: uuid('decision_by').references(() => users.id), decisionAt: timestamp('decision_at', { withTimezone: true }), comment: text('comment'), idempotencyKey: text('idempotency_key'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('catalog_approvals_request_stage_idx').on(t.requestId, t.stage), uniqueIndex('catalog_approvals_request_idempotency_idx').on(t.requestId, t.idempotencyKey)]);

export const catalogTasks = pgTable('catalog_tasks', {
  id: id(), requestId: uuid('request_id').notNull().references(() => catalogRequests.id, { onDelete: 'cascade' }), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  title: text('title').notNull(), status: catalogTaskStatus('status').default('open').notNull(), assigneeId: uuid('assignee_id').references(() => users.id), idempotencyKey: text('idempotency_key'), startedAt: timestamp('started_at', { withTimezone: true }), completedAt: timestamp('completed_at', { withTimezone: true }), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('catalog_tasks_request_idempotency_idx').on(t.requestId, t.idempotencyKey)]);

export const catalogAudit = pgTable('catalog_audit', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), requestId: uuid('request_id').notNull().references(() => catalogRequests.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt(),
});

export const slaPolicies = pgTable('sla_policies', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), timezone: text('timezone').notNull(),
  targets: jsonb('targets').$type<Record<string, { firstResponseSeconds: number; resolutionSeconds: number }>>().notNull(),
  workingHours: jsonb('working_hours').$type<Record<string, Array<{ start: string; end: string }>>>().notNull(),
  allowedPauseStatuses: text('allowed_pause_statuses').array().notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('sla_policies_company_name_idx').on(t.companyId, t.name)]);

export const slaHolidays = pgTable('sla_holidays', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), policyId: uuid('policy_id').notNull().references(() => slaPolicies.id, { onDelete: 'cascade' }), holidayDate: date('holiday_date').notNull(), name: text('name').notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('sla_holidays_policy_date_idx').on(t.policyId, t.holidayDate)]);

export const routingRules = pgTable('routing_rules', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), priority: ticketPriority('priority'), targetGroupId: uuid('target_group_id').references(() => groups.id, { onDelete: 'set null' }), targetAssigneeId: uuid('target_assignee_id').references(() => users.id, { onDelete: 'set null' }), sortOrder: integer('sort_order').default(0).notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('routing_rules_company_order_idx').on(t.companyId, t.sortOrder, t.name)]);

export const ticketSlaSnapshots = pgTable('ticket_sla_snapshots', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), policyId: uuid('policy_id').notNull().references(() => slaPolicies.id), priority: ticketPriority('priority').notNull(), firstResponseTargetSeconds: integer('first_response_target_seconds').notNull(), resolutionTargetSeconds: integer('resolution_target_seconds').notNull(), firstResponseElapsedSeconds: integer('first_response_elapsed_seconds').default(0).notNull(), resolutionElapsedSeconds: integer('resolution_elapsed_seconds').default(0).notNull(), firstResponseAt: timestamp('first_response_at', { withTimezone: true }), resolvedAt: timestamp('resolved_at', { withTimezone: true }), responseBreached: boolean('response_breached').default(false).notNull(), resolutionBreached: boolean('resolution_breached').default(false).notNull(), responseBreachedAt: timestamp('response_breached_at', { withTimezone: true }), resolutionBreachedAt: timestamp('resolution_breached_at', { withTimezone: true }), accumulatedPausedSeconds: integer('accumulated_paused_seconds').default(0).notNull(), paused: boolean('paused').default(false).notNull(), lastCalculatedAt: timestamp('last_calculated_at', { withTimezone: true }).notNull(), cycle: integer('cycle').default(1).notNull(), reopenCount: integer('reopen_count').default(0).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('ticket_sla_snapshots_ticket_idx').on(t.ticketId)]);

export const slaEvents = pgTable('sla_events', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), snapshotId: uuid('snapshot_id').notNull().references(() => ticketSlaSnapshots.id, { onDelete: 'cascade' }), eventKey: text('event_key').notNull(), eventType: text('event_type').notNull(), status: slaEventStatus('status').default('pending').notNull(), dueAt: timestamp('due_at', { withTimezone: true }).notNull(), processedAt: timestamp('processed_at', { withTimezone: true }), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('sla_events_event_key_idx').on(t.companyId, t.eventKey)]);

export const services = pgTable('services', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), description: text('description').notNull(), ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }), active: boolean('active').default(true).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull() }, (t) => [uniqueIndex('services_company_name_idx').on(t.companyId, t.name)]);
export const assets = pgTable('assets', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), assetTag: text('asset_tag').notNull(), type: assetType('type').notNull(), name: text('name').notNull(), serialNumber: text('serial_number'), status: assetStatus('status').default('in_stock').notNull(), custodianId: uuid('custodian_id').references(() => users.id, { onDelete: 'set null' }), siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }), serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }), warrantyExpires: date('warranty_expires'), renewalDate: date('renewal_date'), version: integer('version').default(1).notNull(), metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull() }, (t) => [uniqueIndex('assets_company_tag_idx').on(t.companyId, t.assetTag), uniqueIndex('assets_company_serial_idx').on(t.companyId, t.serialNumber)]);
export const assetHistory = pgTable('asset_history', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), assetId: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), fromCustodianId: uuid('from_custodian_id').references(() => users.id), toCustodianId: uuid('to_custodian_id').references(() => users.id), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt() });
export const problems = pgTable('problems', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), number: text('number').notNull(), title: text('title').notNull(), description: text('description').notNull(), ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }), status: problemStatus('status').default('draft').notNull(), rootCause: text('root_cause'), workaround: text('workaround'), knownError: text('known_error'), resolution: text('resolution'), version: integer('version').default(1).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull() }, (t) => [uniqueIndex('problems_company_number_idx').on(t.companyId, t.number)]);
export const problemTickets = pgTable('problem_tickets', { problemId: uuid('problem_id').notNull().references(() => problems.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), createdAt: createdAt() }, (t) => [primaryKey({ columns: [t.problemId, t.ticketId] })]);
export const problemAudit = pgTable('problem_audit', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), problemId: uuid('problem_id').notNull().references(() => problems.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt() });
export const changeTemplates = pgTable('change_templates', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), type: changeType('type').notNull(), risk: integer('risk').notNull(), implementationPlan: text('implementation_plan').notNull(), testPlan: text('test_plan').notNull(), rollbackPlan: text('rollback_plan').notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt() }, (t) => [uniqueIndex('change_templates_company_name_idx').on(t.companyId, t.name)]);
export const changes = pgTable('changes', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), number: text('number').notNull(), templateId: uuid('template_id').references(() => changeTemplates.id, { onDelete: 'set null' }), type: changeType('type').notNull(), title: text('title').notNull(), description: text('description').notNull(), requesterId: uuid('requester_id').notNull().references(() => users.id), ownerId: uuid('owner_id').references(() => users.id), risk: integer('risk').notNull(), implementationPlan: text('implementation_plan').notNull(), testPlan: text('test_plan').notNull(), rollbackPlan: text('rollback_plan').notNull(), scheduledStart: timestamp('scheduled_start', { withTimezone: true }), scheduledEnd: timestamp('scheduled_end', { withTimezone: true }), outcome: text('outcome'), emergencyReviewedAt: timestamp('emergency_reviewed_at', { withTimezone: true }), status: changeStatus('status').default('draft').notNull(), version: integer('version').default(1).notNull(), approvalVersion: integer('approval_version'), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull() }, (t) => [uniqueIndex('changes_company_number_idx').on(t.companyId, t.number)]);
export const changeApprovals = pgTable('change_approvals', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), changeId: uuid('change_id').notNull().references(() => changes.id, { onDelete: 'cascade' }), approverId: uuid('approver_id').notNull().references(() => users.id), state: changeApprovalState('state').default('pending').notNull(), decisionAt: timestamp('decision_at', { withTimezone: true }), comment: text('comment'), version: integer('version').notNull(), idempotencyKey: text('idempotency_key'), createdAt: createdAt() }, (t) => [uniqueIndex('change_approvals_change_version_idx').on(t.changeId, t.version), uniqueIndex('change_approvals_idempotency_idx').on(t.changeId, t.idempotencyKey)]);
export const changeServices = pgTable('change_services', { changeId: uuid('change_id').notNull().references(() => changes.id, { onDelete: 'cascade' }), serviceId: uuid('service_id').notNull().references(() => services.id, { onDelete: 'cascade' }) }, (t) => [primaryKey({ columns: [t.changeId, t.serviceId] })]);
export const changeAssets = pgTable('change_assets', { changeId: uuid('change_id').notNull().references(() => changes.id, { onDelete: 'cascade' }), assetId: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }) }, (t) => [primaryKey({ columns: [t.changeId, t.assetId] })]);
export const changeAudit = pgTable('change_audit', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), changeId: uuid('change_id').notNull().references(() => changes.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt() });

export const companyRelations = relations(companies, ({ many }) => ({ memberships: many(memberships), departments: many(departments), sites: many(sites), groups: many(groups) }));
export const userRelations = relations(users, ({ many }) => ({ memberships: many(memberships), sessions: many(sessions), recoveryTokens: many(recoveryTokens), peopleAudit: many(peopleAudit) }));

export const knowledgeArticles = pgTable('knowledge_articles', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  title: text('title').notNull(), body: text('body').notNull(), visibility: text('visibility').notNull(), status: text('status').default('draft').notNull(), ownerId: uuid('owner_id').notNull().references(() => users.id), reviewerId: uuid('reviewer_id').references(() => users.id), reviewDueAt: timestamp('review_due_at', { withTimezone: true }), publishedAt: timestamp('published_at', { withTimezone: true }), version: integer('version').default(1).notNull(), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('knowledge_articles_company_title_idx').on(t.companyId, t.title)]);
export const mailboxMessages = pgTable('mailbox_messages', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), messageId: text('message_id').notNull(), sender: text('sender').notNull(), subject: text('subject').notNull(), body: text('body').notNull(), ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }), loopSuppressed: boolean('loop_suppressed').default(false).notNull(), receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('mailbox_messages_company_message_idx').on(t.companyId, t.messageId)]);
export const managedMailReceipts = pgTable('managed_mail_receipts', {
  receiptId: text('receipt_id').primaryKey(),
  result: text('result').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
});
export const managedMailInbox = pgTable('managed_mail_inbox', {
  address: text('address').primaryKey(),
  cursor: text('cursor'),
});
export const outboundEmails = pgTable('outbound_emails', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }), toAddress: text('to_address').notNull(), subject: text('subject').notNull(), body: text('body').notNull(), idempotencyKey: text('idempotency_key').notNull(), state: text('state').default('queued').notNull(), attempts: integer('attempts').default(0).notNull(), nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }), lastError: text('last_error'), messageId: text('message_id'), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('outbound_emails_company_idempotency_idx').on(t.companyId, t.idempotencyKey)]);
export const reportExports = pgTable('report_exports', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), reportType: text('report_type').notNull(), rowCount: integer('row_count').notNull(), createdAt: createdAt(),
});

export const archivedTickets = pgTable('archived_tickets', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), archivedBy: uuid('archived_by').notNull().references(() => users.id), archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(), restoredAt: timestamp('restored_at', { withTimezone: true }), restoredBy: uuid('restored_by').references(() => users.id), reason: text('reason').notNull(),
}, (t) => [uniqueIndex('archived_tickets_company_ticket_idx').on(t.companyId, t.ticketId)]);
export const attachmentBlobs = pgTable('attachment_blobs', {
  attachmentId: uuid('attachment_id').primaryKey().references(() => ticketAttachments.id, { onDelete: 'cascade' }), content: text('content').notNull(), sha256: text('sha256').notNull(), createdAt: createdAt(),
});
export const ticketSatisfaction = pgTable('ticket_satisfaction', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), respondentId: uuid('respondent_id').notNull().references(() => users.id), rating: integer('rating').notNull(), comment: text('comment'), createdAt: createdAt(),
}, (t) => [uniqueIndex('ticket_satisfaction_ticket_respondent_idx').on(t.ticketId, t.respondentId)]);
export const backupManifests = pgTable('backup_manifests', {
  id: id(), companyId: uuid('company_id').references(() => companies.id, { onDelete: 'cascade' }), kind: text('kind').notNull(), manifest: jsonb('manifest').$type<Record<string, unknown>>().notNull(), checksum: text('checksum').notNull(), verifiedAt: timestamp('verified_at', { withTimezone: true }), createdAt: createdAt(),
});

// Persist dry runs separately from directory writes; one company key identifies one immutable input.
export const employeeImports = pgTable('employee_imports', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  actorUserId: uuid('actor_user_id').notNull().references(() => users.id), idempotencyKey: text('idempotency_key').notNull(), sha256: text('sha256').notNull(),
  rows: jsonb('rows').$type<Array<{ row: number; values: string[]; errors: string[] }>>().notNull(), appliedAt: timestamp('applied_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('employee_imports_company_key_idx').on(t.companyId, t.idempotencyKey)]);

// Accord delivery_jobs pattern: enqueue in the business transaction; provider delivery is a later worker.
export const deliveryJobs = pgTable('delivery_jobs', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), kind: text('kind').notNull(),
  eventKey: text('event_key').notNull(), payload: text('payload').notNull(), outboundMessageId: text('outbound_message_id'), ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }), status: text('status').default('pending').notNull(),
  attempts: integer('attempts').default(0).notNull(), nextAt: timestamp('next_at', { withTimezone: true }).defaultNow().notNull(),
  lastError: text('last_error'), providerId: text('provider_id'), createdAt: createdAt(),
  managedRequest: text('managed_request'), managedReceiptSeen: boolean('managed_receipt_seen').default(false).notNull(),
  managedClaim: uuid('managed_claim'),
}, (t) => [uniqueIndex('delivery_jobs_event_key_idx').on(t.companyId, t.eventKey),
  index('delivery_jobs_kind_schedule_idx').on(t.kind, t.nextAt),
  index('delivery_jobs_outbound_message_idx').on(t.companyId, t.outboundMessageId),
  index('delivery_jobs_provider_id_idx').on(t.companyId, t.providerId)]);
export const deliveryAttempts = pgTable('delivery_attempts', { id: id(), jobId: uuid('job_id').notNull().references(() => deliveryJobs.id, { onDelete: 'cascade' }), status: text('status').notNull(), detail: text('detail').notNull(), createdAt: createdAt() });

export const assetImports = pgTable('asset_imports', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), idempotencyKey: text('idempotency_key').notNull(), sha256: text('sha256').notNull(), rows: jsonb('rows').$type<Array<{ row: number; values: Record<string, string>; errors: string[]; duplicate: boolean }>>().notNull(), appliedAt: timestamp('applied_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('asset_imports_company_key_idx').on(t.companyId, t.idempotencyKey)]);

export const ticketViews = pgTable('ticket_views', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), filters: jsonb('filters').$type<Record<string, string>>().notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('ticket_views_owner_name_idx').on(t.companyId, t.userId, t.name)]);
