import { and, asc, eq, ne, or, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { getDb } from '../db/client.ts';
import { catalogApprovals, catalogRequests, changes, users } from '../db/schema.ts';
import type { Role } from './auth/authorization.ts';
import { sentenceLabel } from './labels.ts';

/** What this person can decide right now, oldest first. Follows the rules the decisions themselves check. */
export async function waitingApprovals(companyId: string, userId: string, role: Role) {
  const db = getDb(), first = alias(catalogApprovals, 'manager_step');
  const requests = await db.select({ id: catalogRequests.id, itemType: catalogRequests.itemType, name: users.name, createdAt: catalogRequests.createdAt })
    .from(catalogApprovals)
    .innerJoin(catalogRequests, eq(catalogRequests.id, catalogApprovals.requestId))
    .innerJoin(users, eq(users.id, catalogRequests.requesterId))
    .innerJoin(first, and(eq(first.requestId, catalogRequests.id), eq(first.stage, 'manager')))
    .where(and(eq(catalogRequests.companyId, companyId), eq(catalogRequests.status, 'pending_approval'), eq(catalogApprovals.approverId, userId), eq(catalogApprovals.decision, 'pending'),
      ne(catalogRequests.requesterId, userId),
      or(eq(catalogApprovals.stage, 'manager'), and(eq(first.decision, 'approved'), ne(first.decisionBy, userId)))))
    .orderBy(asc(catalogRequests.createdAt));
  const planned = ['admin', 'it_manager'].includes(role) ? await db.select({ id: changes.id, title: changes.title, name: users.name, createdAt: changes.createdAt })
    .from(changes).innerJoin(users, eq(users.id, changes.requesterId))
    .where(and(eq(changes.companyId, companyId), eq(changes.status, 'pending_approval'), ne(changes.requesterId, userId), or(isNull(changes.ownerId), ne(changes.ownerId, userId)),
      role === 'admin' ? undefined : ne(changes.type, 'emergency')))
    .orderBy(asc(changes.createdAt)) : [];
  return [
    ...requests.map(row => ({ id: row.id, title: `${sentenceLabel(row.itemType)} request`, from: `Requested by ${row.name}`, href: `/catalog/${row.id}`, createdAt: row.createdAt })),
    ...planned.map(row => ({ id: row.id, title: row.title, from: `Change planned by ${row.name}`, href: '/changes', createdAt: row.createdAt })),
  ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}
