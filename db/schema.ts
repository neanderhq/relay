import { relations } from 'drizzle-orm';
import { boolean, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const role = pgEnum('role', ['admin', 'it_manager', 'technician', 'requester', 'approver']);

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

export const companyRelations = relations(companies, ({ many }) => ({ memberships: many(memberships), departments: many(departments), sites: many(sites), groups: many(groups) }));
export const userRelations = relations(users, ({ many }) => ({ memberships: many(memberships), sessions: many(sessions), recoveryTokens: many(recoveryTokens), peopleAudit: many(peopleAudit) }));
