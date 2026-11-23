import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { departments, groups, memberships, peopleAudit, sessions, sites, users } from '../../db/schema.ts';
import { hashPassword } from '../auth/crypto.ts';
import { ROLES, type Role } from '../auth/authorization.ts';
import { parseEmployeeCsv } from './csv.ts';

export type DirectoryResource = 'departments' | 'sites' | 'groups';
const resourceTables = { departments, sites, groups } as const;
const roleRank: Record<Role, number> = { requester: 1, approver: 1, technician: 2, it_manager: 3, admin: 4 };

export function canManageRole(actor: Role, target: Role) {
  return actor === 'admin' || (actor === 'it_manager' && roleRank[target] <= roleRank.technician);
}

function validRole(value: unknown): value is Role { return typeof value === 'string' && ROLES.includes(value as Role); }
async function validateReferences(tx: DatabaseExecutor, companyId: string, input: { departmentId?: string | null; siteId?: string | null; groupId?: string | null }) {
  for (const [key, table] of [['departmentId', departments], ['siteId', sites], ['groupId', groups]] as const) {
    const value = input[key];
    if (value === undefined || value === null || value === '') continue;
    const row = (await tx.select({ id: table.id }).from(table).where(and(eq(table.id, value), eq(table.companyId, companyId))))[0];
    if (!row) throw new Error(`${key} must belong to the selected company`);
  }
}

async function audit(tx: { insert: (table: typeof peopleAudit) => { values: (value: typeof peopleAudit.$inferInsert) => Promise<unknown> } }, companyId: string, actorUserId: string, action: string, details: Record<string, unknown>, targetUserId?: string) {
  await tx.insert(peopleAudit).values({ companyId, actorUserId, targetUserId, action, details });
}

export async function listPeople(companyId: string) {
  const [people, companyDepartments, companySites, companyGroups] = await Promise.all([
    getDb().select({ user: users, membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.companyId, companyId)),
    getDb().select().from(departments).where(eq(departments.companyId, companyId)),
    getDb().select().from(sites).where(eq(sites.companyId, companyId)),
    getDb().select().from(groups).where(eq(groups.companyId, companyId)),
  ]);
  return { people: people.map(({ user, membership }) => ({ id: user.id, email: user.email, name: user.name, active: user.active && membership.active, role: membership.role, departmentId: membership.departmentId, siteId: membership.siteId, groupId: membership.groupId })), departments: companyDepartments, sites: companySites, groups: companyGroups };
}

export async function createPerson(companyId: string, actorUserId: string, actorRole: Role, input: { email: string; name: string; password: string; role: Role; departmentId?: string; siteId?: string; groupId?: string }) {
  if (!validRole(input.role)) throw new Error('Invalid role');
  if (!canManageRole(actorRole, input.role)) throw new Error('Role is not permitted');
  const email = input.email.trim().toLowerCase();
  if (!email || !input.name.trim() || !input.password) throw new Error('Email, name, password, and role are required');
  return getDb().transaction(async (tx) => {
    await validateReferences(tx, companyId, input);
    const existing = (await tx.select().from(users).where(eq(users.email, email)))[0];
    if (existing) throw new Error('Email is already in use');
    const user = (await tx.insert(users).values({ email, name: input.name.trim(), passwordHash: await hashPassword(input.password) }).returning())[0];
    await tx.insert(memberships).values({ userId: user.id, companyId, role: input.role, departmentId: input.departmentId, siteId: input.siteId, groupId: input.groupId });
    await audit(tx, companyId, actorUserId, 'person.created', { role: input.role }, user.id);
    return { id: user.id, email: user.email, name: user.name, active: true, role: input.role, departmentId: input.departmentId ?? null, siteId: input.siteId ?? null, groupId: input.groupId ?? null };
  });
}

export async function updatePerson(companyId: string, actorUserId: string, actorRole: Role, targetUserId: string, input: { name?: string; role?: Role; active?: boolean; departmentId?: string | null; siteId?: string | null; groupId?: string | null }) {
  return getDb().transaction(async (tx) => {
    if (input.role !== undefined && !validRole(input.role)) throw new Error('Invalid role');
    await validateReferences(tx, companyId, input);
    const row = (await tx.select({ user: users, membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, targetUserId))))[0];
    if (!row) throw new Error('Person not found');
    if (!canManageRole(actorRole, row.membership.role as Role) || (input.role && !canManageRole(actorRole, input.role))) throw new Error('Role is not permitted');
    const removingAdmin = row.membership.role === 'admin' && (input.role && input.role !== 'admin' || input.active === false);
    if (removingAdmin) {
      // Lock every admin membership first so two concurrent demotions cannot both see "another admin remains".
      const admins = await tx.select({ userId: memberships.userId, userActive: users.active }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.role, 'admin'), eq(memberships.active, true))).orderBy(asc(memberships.userId)).for('update', { of: memberships });
      if (admins.filter((admin) => admin.userActive).length <= 1) throw new Error('The company must retain an active admin');
    }
    const now = new Date();
    const userChanges = { ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.active === undefined ? {} : { active: input.active }) };
    if (Object.keys(userChanges).length) await tx.update(users).set(userChanges).where(eq(users.id, targetUserId));
    const membershipChanges = { ...(input.role === undefined ? {} : { role: input.role }), ...(input.active === undefined ? {} : { active: input.active }), ...(input.departmentId === undefined ? {} : { departmentId: input.departmentId }), ...(input.siteId === undefined ? {} : { siteId: input.siteId }), ...(input.groupId === undefined ? {} : { groupId: input.groupId }) };
    if (Object.keys(membershipChanges).length) await tx.update(memberships).set(membershipChanges).where(and(eq(memberships.userId, targetUserId), eq(memberships.companyId, companyId)));
    if (input.active === false) await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, targetUserId), isNull(sessions.revokedAt)));
    await audit(tx, companyId, actorUserId, 'person.updated', { changes: input }, targetUserId);
    return { ...row.user, ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.active === undefined ? {} : { active: input.active }), role: input.role ?? row.membership.role, active: input.active ?? (row.user.active && row.membership.active), departmentId: input.departmentId === undefined ? row.membership.departmentId : input.departmentId, siteId: input.siteId === undefined ? row.membership.siteId : input.siteId, groupId: input.groupId === undefined ? row.membership.groupId : input.groupId };
  });
}

export async function createResource(companyId: string, actorUserId: string, resource: DirectoryResource, name: string) {
  if (!name.trim() || name.length > 200) throw new Error('Name is required');
  const table = resourceTables[resource];
  const [created] = await getDb().insert(table).values({ companyId, name: name.trim() }).returning();
  await getDb().insert(peopleAudit).values({ companyId, actorUserId, action: `${resource}.created`, details: { name: created.name } });
  return created;
}

export function validateEmployeeCsv(csv: string) {
  return parseEmployeeCsv(csv);
}
