import { and, asc, count, eq, exists, ilike, inArray, or } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { knowledgeArticles, ticketMessages, tickets, ticketViews } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { ConflictError, ForbiddenError } from '../validation.ts';
import { ticketAccess, visibleTicket, staffRoles } from './access.ts';
import { serializeTicket, updateTicket, ticketTransitions, type TicketStatus } from './service.ts';
export type TicketFilters = { status?: string; priority?: string; assigneeId?: string; groupId?: string; q?: string; page?: number; pageSize?: number };
export function validateFilters(input: TicketFilters) {
  if (input.status && !(input.status in ticketTransitions)) throw new Error('Invalid ticket status');
  if (input.priority && !['p1','p2','p3','p4'].includes(input.priority)) throw new Error('Invalid priority');
  for (const id of [input.assigneeId, input.groupId]) if (id && id !== 'unassigned' && !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid filter ID');
  const page = input.page ?? 1; const pageSize = input.pageSize ?? 25;
  if (!Number.isInteger(page) || page < 1 || page > 100000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error('Invalid pagination');
  if (input.q && input.q.length > 200) throw new Error('Search is too long');
  return { ...input, page, pageSize };
}
export async function queryTickets(companyId: string, userId: string, role: Role, input: TicketFilters = {}) {
  const f = validateFilters(input); const db = getDb();
  const pattern = f.q ? `%${f.q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
  const search = pattern ? or(ilike(tickets.subject, pattern), ilike(tickets.description, pattern), exists(db.select({ id: ticketMessages.id }).from(ticketMessages).where(and(eq(ticketMessages.ticketId, tickets.id), eq(ticketMessages.visibility, 'public'), ilike(ticketMessages.body, pattern))))) : undefined;
  const { isNull } = await import('drizzle-orm');
  const predicate = and(ticketAccess(companyId, userId, role), f.status ? eq(tickets.status, f.status as TicketStatus) : undefined, f.priority ? eq(tickets.priority, f.priority as 'p1') : undefined, f.groupId ? eq(tickets.groupId, f.groupId) : undefined, f.assigneeId ? f.assigneeId === 'unassigned' ? isNull(tickets.assigneeId) : eq(tickets.assigneeId, f.assigneeId) : undefined, search);
  const rows = await db.select().from(tickets).where(predicate).orderBy(asc(tickets.createdAt), asc(tickets.id)).limit(f.pageSize).offset((f.page - 1) * f.pageSize);
  const [total] = await db.select({ total: count() }).from(tickets).where(predicate);
  return { tickets: rows.map((t) => serializeTicket(t, role)), page: f.page, pageSize: f.pageSize, total: total.total };
}
export async function searchHelp(companyId: string, userId: string, role: Role, q: string) {
  if (!q.trim()) return { articles: [], tickets: [] };
  const results = await queryTickets(companyId, userId, role, { q, pageSize: 20 });
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const articles = await getDb().select({ id: knowledgeArticles.id, title: knowledgeArticles.title, body: knowledgeArticles.body }).from(knowledgeArticles).where(and(eq(knowledgeArticles.companyId, companyId), eq(knowledgeArticles.status, 'published'), staffRoles.includes(role) ? undefined : eq(knowledgeArticles.visibility, 'employee'), or(ilike(knowledgeArticles.title, pattern), ilike(knowledgeArticles.body, pattern)))).orderBy(asc(knowledgeArticles.title)).limit(20);
  return { articles, tickets: results.tickets };
}
export async function saveView(companyId: string, userId: string, name: string, filters: Record<string, string>) {
  if (!name.trim() || name.length > 100) throw new Error('View name is required');
  if (Object.keys(filters).some((k) => !['status','priority','assigneeId','groupId','q'].includes(k)) || Object.values(filters).some((v) => typeof v !== 'string')) throw new Error('Invalid view filters');
  validateFilters(filters);
  const [view] = await getDb().insert(ticketViews).values({ companyId, userId, name: name.trim(), filters }).onConflictDoUpdate({ target: [ticketViews.companyId, ticketViews.userId, ticketViews.name], set: { filters } }).returning();
  return view;
}
export async function listViews(companyId: string, userId: string) { return getDb().select().from(ticketViews).where(and(eq(ticketViews.companyId, companyId), eq(ticketViews.userId, userId))).orderBy(asc(ticketViews.name)); }
// Each record has an independent transaction/version; partial conflicts are explicit and never silently overwrite.
export async function bulkUpdateTickets(companyId: string, userId: string, role: Role, records: Array<{ id: string; version: number }>, changes: Parameters<typeof updateTicket>[4]) {
  if (!staffRoles.includes(role)) throw new ForbiddenError('Only staff may update tickets in bulk');
  if (!Array.isArray(records) || !records.length || records.length > 100 || new Set(records.map((r) => r.id)).size !== records.length) throw new Error('Select 1–100 distinct tickets');
  const allowed = new Set(['version','status','assigneeId','groupId','impact','urgency','resolution']);
  if (Object.keys(changes).some((k) => !allowed.has(k))) throw new Error('Unsupported bulk change');
  const visible = await getDb().select({ id: tickets.id }).from(tickets).where(and(ticketAccess(companyId, userId, role), inArray(tickets.id, records.map((r) => r.id))));
  if (visible.length !== records.length) throw new Error('One or more tickets are not available');
  const results = [];
  for (const record of records) {
    try { await visibleTicket(getDb(), companyId, userId, role, record.id); const ticket = await updateTicket(companyId, userId, role, record.id, { ...changes, version: record.version }); results.push({ id: record.id, ok: true, ticket }); }
    catch (error) { results.push({ id: record.id, ok: false, status: error instanceof ConflictError ? 409 : 400, error: error instanceof Error ? error.message : 'Unable to update' }); }
  }
  return results;
}
