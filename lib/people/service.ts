import { and, asc, eq, exists, gt, isNull, ne, notInArray } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assetHistory, assets, catalogRequests, departments, groups, invitations, memberships, peopleAudit, recoveryTokens, sessions, sites, ticketAudit, tickets, users } from '../../db/schema.ts';
import { initializePassword, lockIdentity, managedIdentity } from '../auth/managed-identity.ts';
import { recordTicketChange } from '../sla/service.ts';
import { ROLES, type Role } from '../auth/authorization.ts';
import { reassignInactiveApprovalsInTransaction } from '../catalog/service.ts';
import { assertCanWork } from '../tickets/access.ts';
import { ConflictError, NotFoundError } from '../validation.ts';

export type DirectoryResource = 'departments' | 'sites' | 'groups';
const resourceTables = { departments, sites, groups } as const;
const roleRank: Record<Role, number> = { requester: 1, approver: 1, technician: 2, it_manager: 3, admin: 4 };

export function canManageRole(actor: Role, target: Role) {
  return validRole(target) && (actor === 'admin' || (actor === 'it_manager' && roleRank[target] <= roleRank.technician));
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
  const db = getDb();
  const outstandingInvitation = exists(db.select({ id: invitations.id }).from(invitations).where(and(
    eq(invitations.companyId, memberships.companyId), eq(invitations.email, users.email),
    eq(invitations.role, memberships.role), isNull(invitations.usedAt), gt(invitations.expiresAt, new Date()),
  ))).mapWith(Boolean).as('outstanding_invitation');
  const [people, companyDepartments, companySites, companyGroups] = await Promise.all([
    db.select({ user: users, membership: memberships, outstandingInvitation }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.companyId, companyId)),
    getDb().select().from(departments).where(eq(departments.companyId, companyId)),
    getDb().select().from(sites).where(eq(sites.companyId, companyId)),
    getDb().select().from(groups).where(eq(groups.companyId, companyId)),
  ]);
  const directory = people.map(({ user, membership, outstandingInvitation }) => {
    const awaitingInvitation = membership.awaitingInvitation && !membership.invitationEnrollmentBlocked;
    return { id: user.id, email: user.email, name: user.name, active: user.active && membership.active, awaitingInvitation, canCancelInvitation: awaitingInvitation && outstandingInvitation, role: membership.role, departmentId: membership.departmentId, siteId: membership.siteId, groupId: membership.groupId, managerId: membership.managerId };
  });
  return { people: directory, departments: companyDepartments, sites: companySites, groups: companyGroups };
}

export async function listActiveDirectory(companyId: string) {
  const people = await getDb().select({ id: users.id, name: users.name, role: memberships.role })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.companyId, companyId), eq(memberships.active, true), eq(users.active, true)));
  return { people };
}

export async function createPerson(companyId: string, actorUserId: string, actorRole: Role, input: { email: string; name: string; password: string; role: Role; departmentId?: string; siteId?: string; groupId?: string }) {
  if (!validRole(input.role)) throw new Error('Invalid role');
  if (!canManageRole(actorRole, input.role)) throw new Error('Role is not permitted');
  const email = input.email.trim().toLowerCase();
  if (!email || !input.name.trim() || !input.password) throw new Error('Email, name, password, and role are required');
  return getDb().transaction(async (tx) => {
    await validateReferences(tx, companyId, input);
    const identity = managedIdentity();
    if (identity) await lockIdentity(tx, email);
    const existing = (await tx.select().from(users).where(eq(users.email, email)))[0];
    if (existing) throw new Error('Email is already in use');
    const credentials = await initializePassword(identity, { email, name: input.name.trim(), managedIdentity: null }, input.password);
    const user = (await tx.insert(users).values({ email, name: input.name.trim(), ...credentials }).returning())[0];
    await tx.insert(memberships).values({ userId: user.id, companyId, role: input.role, departmentId: input.departmentId, siteId: input.siteId, groupId: input.groupId });
    await audit(tx, companyId, actorUserId, 'person.created', { role: input.role }, user.id);
    return { id: user.id, email: user.email, name: user.name, active: true, role: input.role, departmentId: input.departmentId ?? null, siteId: input.siteId ?? null, groupId: input.groupId ?? null };
  });
}

export async function updatePerson(companyId: string, actorUserId: string, actorRole: Role, targetUserId: string, input: { name?: string; role?: Role; active?: boolean; departmentId?: string | null; siteId?: string | null; groupId?: string | null; managerId?: string | null; reassignTo?: string; reassignOnly?: boolean; cancelInvitation?: boolean }) {
  return getDb().transaction(async (tx) => {
    if (input.role !== undefined && !validRole(input.role)) throw new Error('Invalid role');
    await validateReferences(tx, companyId, input);
    const [user] = await tx.select().from(users).where(eq(users.id, targetUserId)).for('no key update');
    const [membership] = user ? await tx.select().from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, targetUserId))) : [];
    if (!user || !membership) throw new NotFoundError('Person not found');
    const row = { user, membership };
    if (!canManageRole(actorRole, row.membership.role as Role) || (input.role && !canManageRole(actorRole, input.role))) throw new Error('Role is not permitted');
    if (membership.awaitingInvitation && input.active === true) throw new ConflictError('The person must accept a current invitation');
    if (!membership.awaitingInvitation && (input.cancelInvitation || input.reassignOnly)) throw new ConflictError('This membership no longer requires an invitation');
    const removingAdmin = !membership.awaitingInvitation && row.membership.role === 'admin' && (input.role && input.role !== 'admin' || input.active === false);
    if (removingAdmin) {
      // Lock every admin membership first so two concurrent demotions cannot both see "another admin remains".
      const admins = await tx.select({ userId: memberships.userId, userActive: users.active }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.role, 'admin'), eq(memberships.active, true))).orderBy(asc(memberships.userId)).for('update', { of: memberships });
      if (admins.filter((admin) => admin.userActive).length <= 1) throw new Error('The company must retain an active admin');
    }
    if (input.managerId) {
      const [manager] = await tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, input.managerId), eq(memberships.active, true), eq(users.active, true)));
      if (!manager || input.managerId === targetUserId) throw new Error('Manager must be another active company member');
    }
    const now = new Date();
    let deactivateAccount = false;
    let revokeAccountAccess = false;
    if (input.active === false || input.reassignOnly) {
      const replacementId = input.reassignTo ?? actorUserId;
      const [replacement] = await tx.select({ member: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, replacementId), eq(memberships.active, true), eq(users.active, true)));
      if (!replacement || replacementId === targetUserId || !['admin', 'it_manager', 'technician'].includes(replacement.member.role)) throw new Error('Choose another active staff member for reassignment');
      const assigned = await tx.select().from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.assigneeId, targetUserId), notInArray(tickets.status, ['resolved', 'closed', 'cancelled']))).orderBy(asc(tickets.id)).for('update');
      for (const ticket of assigned) {
        const ok = await assertCanWork(tx, companyId, replacementId, ticket.groupId).then(() => true, () => false); const assigneeId = ok ? replacementId : null;
        const [updated] = await tx.update(tickets).set({ assigneeId, version: ticket.version + 1, updatedAt: now }).where(eq(tickets.id, ticket.id)).returning();
        await recordTicketChange(tx, companyId, updated, ticket);
        await tx.insert(ticketAudit).values({ companyId, ticketId: ticket.id, actorUserId, action: 'ticket.deactivation_reassigned', details: { from: targetUserId, to: assigneeId } });
      }
      const custody = await tx.select().from(assets).where(and(eq(assets.companyId, companyId), eq(assets.custodianId, targetUserId))).for('update');
      for (const asset of custody) {
        await tx.update(assets).set({ custodianId: replacementId, updatedAt: now }).where(eq(assets.id, asset.id));
        await tx.insert(assetHistory).values({ companyId, assetId: asset.id, actorUserId, action: 'deactivation_transfer', fromCustodianId: targetUserId, toCustodianId: replacementId, details: {} });
      }
      const requests = await tx.select().from(catalogRequests).where(and(eq(catalogRequests.companyId, companyId), eq(catalogRequests.status, 'pending_approval'))).orderBy(asc(catalogRequests.id)).for('update');
      for (const request of requests) {
        await reassignInactiveApprovalsInTransaction(tx, request, actorUserId, targetUserId, { deactivating: input.active === false });
      }
      if (input.active === false) {
        const otherMemberships = await tx.select({
          active: memberships.active,
          awaitingInvitation: memberships.awaitingInvitation,
          invitationEnrollmentBlocked: memberships.invitationEnrollmentBlocked,
        }).from(memberships).where(and(eq(memberships.userId, targetUserId), ne(memberships.companyId, companyId)));
        revokeAccountAccess = !otherMemberships.some((member) => member.active);
        // An eligible pending membership still needs the existing account to accept its invitation.
        deactivateAccount = revokeAccountAccess && !otherMemberships.some((member) => member.awaitingInvitation && !member.invitationEnrollmentBlocked);
      }
    }
    const userChanges = { ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.active === true ? { active: true } : {}), ...(input.active === false && deactivateAccount ? { active: false } : {}) };
    if (Object.keys(userChanges).length) await tx.update(users).set(userChanges).where(eq(users.id, targetUserId));
    const membershipChanges = { ...(input.managerId === undefined ? {} : { managerId: input.managerId }), ...(input.role === undefined ? {} : { role: input.role }), ...(input.active === undefined ? {} : { active: input.active }), ...(input.departmentId === undefined ? {} : { departmentId: input.departmentId }), ...(input.siteId === undefined ? {} : { siteId: input.siteId }), ...(input.groupId === undefined ? {} : { groupId: input.groupId }) };
    const blockEnrollment = input.active === false && membership.awaitingInvitation;
    if (Object.keys(membershipChanges).length) {
      await tx.update(memberships).set({ ...membershipChanges, ...(blockEnrollment ? { invitationEnrollmentBlocked: true } : {}) })
        .where(and(eq(memberships.userId, targetUserId), eq(memberships.companyId, companyId)));
    }
    if (input.cancelInvitation || input.active === false || (input.role !== undefined && input.role !== membership.role)) {
      await tx.update(invitations).set({ usedAt: now }).where(and(eq(invitations.companyId, companyId), eq(invitations.email, user.email), isNull(invitations.usedAt)));
    }
    if (revokeAccountAccess) {
      await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, targetUserId), isNull(sessions.revokedAt)));
      await tx.update(recoveryTokens).set({ usedAt: now }).where(and(eq(recoveryTokens.userId, targetUserId), isNull(recoveryTokens.usedAt)));
    }
    await audit(tx, companyId, actorUserId, 'person.updated', { changes: input }, targetUserId);
    return { id: row.user.id, email: row.user.email, name: row.user.name, ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.active === undefined ? {} : { active: input.active }), role: input.role ?? row.membership.role, active: input.active ?? (row.user.active && row.membership.active), departmentId: input.departmentId === undefined ? row.membership.departmentId : input.departmentId, siteId: input.siteId === undefined ? row.membership.siteId : input.siteId, groupId: input.groupId === undefined ? row.membership.groupId : input.groupId };
  });
}

export async function createResource(companyId: string, actorUserId: string, resource: DirectoryResource, name: string, sensitive = false) {
  if (!name.trim() || name.length > 200) throw new Error('Name is required');
  const table = resourceTables[resource];
  const [created] = await getDb().insert(table).values({ companyId, name: name.trim(), ...(resource === 'groups' ? { sensitive } : {}) }).returning();
  await getDb().insert(peopleAudit).values({ companyId, actorUserId, action: `${resource}.created`, details: { name: created.name } });
  return created;
}

