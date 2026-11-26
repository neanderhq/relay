import { and, eq, exists, isNull, notExists, or, type SQL } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { archivedTickets, groups, memberships, tickets, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { NotFoundError } from '../validation.ts';
export const staffRoles: Role[] = ['admin', 'it_manager', 'technician'];
export async function assertCanWork(tx: DatabaseExecutor, companyId: string, userId: string, groupId: string | null) {
  if (!groupId) return;
  const [member] = await tx.select({ role: memberships.role, groupId: memberships.groupId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true)));
  if (!member) throw new Error('User is not active in this company');
  if (member.role !== 'technician') return;
  const [group] = await tx.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.companyId, companyId)));
  if (!group) throw new NotFoundError('Group not found');
  if (!group.sensitive) return;
  if (member.groupId !== groupId) throw new Error('User cannot work in this sensitive group');
}
export function ticketAccess(companyId: string, userId: string, role: Role, tx: DatabaseExecutor = getDb()): SQL {
  const member = exists(tx.select({ id: memberships.userId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))));
  const notArchived = notExists(tx.select({ id: archivedTickets.id }).from(archivedTickets).where(and(eq(archivedTickets.ticketId, tickets.id), isNull(archivedTickets.restoredAt))));
  const unrestricted = notExists(tx.select({ id: groups.id }).from(groups).where(and(eq(groups.id, tickets.groupId), eq(groups.companyId, companyId), eq(groups.sensitive, true))));
  const inGroup = exists(tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.groupId, tickets.groupId), eq(memberships.active, true))));
  const record = ['admin', 'it_manager'].includes(role) ? undefined : role === 'technician' ? or(unrestricted, inGroup) : eq(tickets.requesterId, userId);
  return and(eq(tickets.companyId, companyId), member, record, staffRoles.includes(role) ? undefined : notArchived)!;
}
export async function visibleTicket(tx: DatabaseExecutor, companyId: string, userId: string, role: Role, id: string, lock = false) {
  const query = tx.select().from(tickets).where(and(eq(tickets.id, id), ticketAccess(companyId, userId, role, tx)));
  const [ticket] = await (lock ? query.for('update') : query);
  if (!ticket) throw new NotFoundError('Ticket not found');
  return ticket;
}
