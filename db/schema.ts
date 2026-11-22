import { relations } from 'drizzle-orm';
import { boolean, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const role = pgEnum('role', ['admin', 'it_manager', 'technician', 'requester', 'approver']);
export const ticketType = pgEnum('ticket_type', ['incident', 'service_request']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened']);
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

const id = () => uuid('id').defaultRandom().primaryKey();
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

export const companies = pgTable('companies', {
  id: id(), name: text('name').notNull(), slug: text('slug').notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('companies_slug_idx').on(t.slug)]);

export const departments = pgTable('departments', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('departments_company_name_idx').on(t.companyId, t.name)]);
export const sites = pgTable('sites', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('sites_company_name_idx').on(t.companyId, t.name)]);
export const groups = pgTable('groups', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), name: text('name').notNull(), active: boolean('active').default(true).notNull() }, (t) => [uniqueIndex('groups_company_name_idx').on(t.companyId, t.name)]);

export const users = pgTable('users', { id: id(), email: text('email').notNull(), name: text('name').notNull(), passwordHash: text('password_hash').notNull(), active: boolean('active').default(true).notNull(), passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).defaultNow().notNull(), createdAt: createdAt() }, (t) => [uniqueIndex('users_email_idx').on(t.email)]);
export const memberships = pgTable('memberships', { userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), role: role('role').notNull(), departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }), siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }), groupId: uuid('group_id').references(() => groups.id, { onDelete: 'set null' }), active: boolean('active').default(true).notNull() }, (t) => [primaryKey({ columns: [t.userId, t.companyId] })]);

export const invitations = pgTable('invitations', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), email: text('email').notNull(), role: role('role').notNull(), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), usedAt: timestamp('used_at', { withTimezone: true }), invitedBy: uuid('invited_by').notNull().references(() => users.id), createdAt: createdAt() }, (t) => [uniqueIndex('invitations_token_hash_idx').on(t.tokenHash)]);
export const recoveryTokens = pgTable('recovery_tokens', { id: id(), userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), usedAt: timestamp('used_at', { withTimezone: true }), createdAt: createdAt() }, (t) => [uniqueIndex('recovery_token_hash_idx').on(t.tokenHash)]);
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
  status: ticketStatus('status').default('open').notNull(), majorIncidentId: uuid('major_incident_id'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }), closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('tickets_company_updated_idx').on(t.companyId, t.updatedAt)]);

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
});

export const ticketAudit = pgTable('ticket_audit', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }), actorUserId: uuid('actor_user_id').notNull().references(() => users.id), action: text('action').notNull(), details: jsonb('details').$type<Record<string, unknown>>().notNull(), createdAt: createdAt(),
});

export const catalogForms = pgTable('catalog_forms', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  itemType: catalogItemType('item_type').notNull(), version: integer('version').notNull(), title: text('title').notNull(),
  schema: jsonb('schema').$type<Record<string, unknown>>().notNull(), active: boolean('active').default(true).notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('catalog_forms_company_type_version_idx').on(t.companyId, t.itemType, t.version)]);

export const catalogRequests = pgTable('catalog_requests', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  formId: uuid('form_id').notNull().references(() => catalogForms.id), requesterId: uuid('requester_id').notNull().references(() => users.id),
  itemType: catalogItemType('item_type').notNull(), formVersion: integer('form_version').notNull(), formData: jsonb('form_data').$type<Record<string, unknown>>().notNull(),
  status: catalogRequestStatus('status').default('pending_approval').notNull(), ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
  cancellationReason: text('cancellation_reason'), createdAt: createdAt(), updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('catalog_requests_company_updated_idx').on(t.companyId, t.updatedAt)]);

export const catalogApprovals = pgTable('catalog_approvals', {
  id: id(), requestId: uuid('request_id').notNull().references(() => catalogRequests.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }), stage: approvalStage('stage').notNull(), approverId: uuid('approver_id').notNull().references(() => users.id),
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

export const companyRelations = relations(companies, ({ many }) => ({ memberships: many(memberships), departments: many(departments), sites: many(sites), groups: many(groups) }));
export const userRelations = relations(users, ({ many }) => ({ memberships: many(memberships), sessions: many(sessions), recoveryTokens: many(recoveryTokens), peopleAudit: many(peopleAudit) }));
