import { and, asc, eq, inArray, isNull, notExists, or } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { archivedTickets, memberships, ticketAttachments, ticketAudit, ticketLinks, ticketMessages, ticketTasks, tickets, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { ensureTicketSla, recordHumanResponse, recordTicketChange, routeTicket } from '../sla/service.ts';

export type TicketType = 'incident' | 'service_request';
export type TicketStatus = 'open' | 'in_progress' | 'pending' | 'resolved' | 'closed' | 'reopened';
export type TicketPriority = 'p1' | 'p2' | 'p3' | 'p4';
export type Visibility = 'public' | 'private';
export const staffRoles: Role[] = ['admin', 'it_manager', 'technician'];
const isStaff = (role: Role) => staffRoles.includes(role);

export function derivePriority(impact: number, urgency: number): TicketPriority {
  level(impact);
  level(urgency);
  if (impact === 1 && urgency === 1) return 'p1';
  if (Math.min(impact, urgency) <= 2) return 'p2';
  if (Math.min(impact, urgency) <= 3) return 'p3';
  return 'p4';
}
function level(value: number) { if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error('Impact and urgency must be integers from 1 to 4'); }
function textValue(value: unknown, field: string, max = 5000) { if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} is required`); return value.trim(); }

async function companyUser(tx: DatabaseExecutor, companyId: string, userId: string) {
  const row = (await tx.select({ user: users, membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))))[0];
  if (!row) throw new Error('User is not active in this company');
  return row;
}
async function audit(tx: DatabaseExecutor, companyId: string, ticketId: string, actorUserId: string, action: string, details: Record<string, unknown>) {
  await tx.insert(ticketAudit).values({ companyId, ticketId, actorUserId, action, details });
}
async function ticketFor(tx: DatabaseExecutor, companyId: string, ticketId: string) {
  const row = (await tx.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.companyId, companyId))))[0];
  if (!row) throw new Error('Ticket not found');
  return row;
}
function canView(ticket: Pick<typeof tickets.$inferSelect, 'requesterId'>, userId: string, role: Role) { return isStaff(role) || ticket.requesterId === userId; }

export async function createTicket(companyId: string, actorUserId: string, actorRole: Role, input: { type: TicketType; subject: string; description: string; impact: number; urgency: number; assigneeId?: string | null }) {
  if (input.type !== 'incident' && input.type !== 'service_request') throw new Error('Invalid ticket type');
  const subject = textValue(input.subject, 'Subject', 200); const description = textValue(input.description, 'Description'); level(input.impact); level(input.urgency);
  return getDb().transaction(async (tx) => {
    await companyUser(tx, companyId, actorUserId);
    let assigneeId = input.assigneeId ?? null;
    if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Assignee must be a technician or manager'); }
    if (assigneeId && !isStaff(actorRole)) throw new Error('Only staff may assign tickets');
    const priority = derivePriority(input.impact, input.urgency);
    const draft = { companyId, type: input.type, subject, description, requesterId: actorUserId, assigneeId, impact: input.impact, urgency: input.urgency, priority };
    assigneeId = await routeTicket(tx, companyId, draft);
    const [ticket] = await tx.insert(tickets).values({ ...draft, assigneeId }).returning();
    await ensureTicketSla(tx, companyId, ticket);
    await audit(tx, companyId, ticket.id, actorUserId, 'ticket.created', { type: input.type, priority: ticket.priority });
    return ticket;
  });
}

export async function listTickets(companyId: string, actorUserId: string, actorRole: Role, status?: TicketStatus) {
  const predicates = [eq(tickets.companyId, companyId), status ? eq(tickets.status, status) : undefined];
  const scoped = isStaff(actorRole) ? undefined : eq(tickets.requesterId, actorUserId);
  const visible = isStaff(actorRole) ? undefined : notExists(getDb().select({ id: archivedTickets.id }).from(archivedTickets).where(and(eq(archivedTickets.ticketId, tickets.id), isNull(archivedTickets.restoredAt))));
  const rows = await getDb().select({ ticket: tickets, requester: users }).from(tickets).innerJoin(users, eq(users.id, tickets.requesterId)).where(and(...predicates, scoped, visible)).orderBy(asc(tickets.createdAt));
  return rows.map(({ ticket, requester }) => ({ ...ticket, requester: { id: requester.id, name: requester.name } }));
}

export async function getTicket(companyId: string, actorUserId: string, actorRole: Role, ticketId: string) {
  const ticket = await ticketFor(getDb(), companyId, ticketId); const archived = (await getDb().select({ id: archivedTickets.id }).from(archivedTickets).where(and(eq(archivedTickets.ticketId, ticketId), isNull(archivedTickets.restoredAt))))[0]; if (archived && !isStaff(actorRole)) throw new Error('Ticket not found'); if (!canView(ticket, actorUserId, actorRole)) throw new Error('Ticket not found');
  const [messages, tasks, links, attachments] = await Promise.all([
    getDb().select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticketId), isStaff(actorRole) ? undefined : eq(ticketMessages.visibility, 'public'))).orderBy(asc(ticketMessages.createdAt)),
    isStaff(actorRole) ? getDb().select().from(ticketTasks).where(eq(ticketTasks.ticketId, ticketId)).orderBy(asc(ticketTasks.createdAt)) : Promise.resolve([]),
    getDb().select().from(ticketLinks).where(or(eq(ticketLinks.ticketId, ticketId), eq(ticketLinks.linkedTicketId, ticketId))),
    getDb().select().from(ticketAttachments).where(and(eq(ticketAttachments.ticketId, ticketId), isStaff(actorRole) ? undefined : eq(ticketAttachments.visibility, 'public'))),
  ]);
  return { ticket, messages, tasks, links, attachments };
}

export async function updateTicket(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, input: { status?: TicketStatus; impact?: number; urgency?: number; assigneeId?: string | null; majorIncidentId?: string | null }) {
  if (!isStaff(actorRole)) { if (input.status !== 'reopened') throw new Error('Only staff may update tickets'); }
  return getDb().transaction(async (tx) => {
    const current = await ticketFor(tx, companyId, ticketId);
    if (!isStaff(actorRole) && current.requesterId !== actorUserId) throw new Error('Ticket not found');
    if (input.status && !['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened'].includes(input.status)) throw new Error('Invalid status');
    const impact = input.impact ?? current.impact; const urgency = input.urgency ?? current.urgency; level(impact); level(urgency);
    const assigneeId = input.assigneeId === undefined ? current.assigneeId : input.assigneeId;
    if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Assignee must be a technician or manager'); }
    if (input.majorIncidentId) await ticketFor(tx, companyId, input.majorIncidentId);
    if (!isStaff(actorRole) && assigneeId !== current.assigneeId) throw new Error('Only staff may assign tickets');
    const status = input.status ?? current.status; const now = new Date();
    const majorIncidentId = input.majorIncidentId === undefined ? current.majorIncidentId : input.majorIncidentId;
    const [updated] = await tx.update(tickets).set({ impact, urgency, priority: derivePriority(impact, urgency), status, assigneeId, majorIncidentId, resolvedAt: ['resolved', 'closed'].includes(status) ? current.resolvedAt ?? now : null, closedAt: status === 'closed' ? current.closedAt ?? now : null, updatedAt: now }).where(eq(tickets.id, ticketId)).returning();
    await recordTicketChange(tx, companyId, updated, current, actorUserId);
    await audit(tx, companyId, ticketId, actorUserId, 'ticket.updated', { status, impact, urgency, assigneeId, majorIncidentId }); return updated;
  });
}

export async function addMessage(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, body: string, visibility: Visibility, idempotencyKey?: string) {
  const clean = textValue(body, 'Message'); if (visibility === 'private' && !isStaff(actorRole)) throw new Error('Only staff may add private notes');
  return getDb().transaction(async (tx) => {
    const ticket = await ticketFor(tx, companyId, ticketId); if (!canView(ticket, actorUserId, actorRole)) throw new Error('Ticket not found');
    if (!isStaff(actorRole) && visibility !== 'public') throw new Error('Only staff may add private notes');
    if (!isStaff(actorRole) && ticket.requesterId !== actorUserId) throw new Error('Ticket not found');
    if (idempotencyKey) { const existing = (await tx.select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.idempotencyKey, idempotencyKey))))[0]; if (existing) return existing; }
    const [message] = await tx.insert(ticketMessages).values({ ticketId, authorUserId: actorUserId, body: clean, visibility, idempotencyKey }).returning();
    if (visibility === 'public' && actorUserId !== ticket.requesterId) await recordHumanResponse(tx, companyId, ticketId);
    await audit(tx, companyId, ticketId, actorUserId, visibility === 'private' ? 'ticket.private_note_added' : 'ticket.reply_added', {}); return message;
  });
}

export async function addTask(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, title: string, assigneeId?: string | null, idempotencyKey?: string) {
  if (!isStaff(actorRole)) throw new Error('Only staff may create tasks'); const clean = textValue(title, 'Task title', 200);
  return getDb().transaction(async (tx) => { await ticketFor(tx, companyId, ticketId); if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Task assignee must be staff'); } if (idempotencyKey) { const existing = (await tx.select().from(ticketTasks).where(and(eq(ticketTasks.ticketId, ticketId), eq(ticketTasks.idempotencyKey, idempotencyKey))))[0]; if (existing) return existing; } const [task] = await tx.insert(ticketTasks).values({ ticketId, title: clean, assigneeId: assigneeId ?? null, idempotencyKey }).returning(); await audit(tx, companyId, ticketId, actorUserId, 'ticket.task_added', { taskId: task.id }); return task; });
}

export async function linkTickets(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, linkedTicketId: string, relation: 'related' | 'duplicate') {
  if (!isStaff(actorRole)) throw new Error('Only staff may link tickets'); if (ticketId === linkedTicketId) throw new Error('A ticket cannot link to itself');
  return getDb().transaction(async (tx) => { await ticketFor(tx, companyId, ticketId); await ticketFor(tx, companyId, linkedTicketId); const existing = (await tx.select().from(ticketLinks).where(and(eq(ticketLinks.ticketId, ticketId), eq(ticketLinks.linkedTicketId, linkedTicketId), eq(ticketLinks.relation, relation))))[0]; if (existing) return existing; const [link] = await tx.insert(ticketLinks).values({ ticketId, linkedTicketId, relation, createdBy: actorUserId }).returning(); await audit(tx, companyId, ticketId, actorUserId, 'ticket.linked', { linkedTicketId, relation }); return link; });
}

export async function addAttachmentMetadata(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, input: { filename: string; contentType: string; byteSize: number; storageKey: string; visibility: 'public' | 'private'; messageId?: string | null }) {
  if (!isStaff(actorRole) && input.visibility !== 'public') throw new Error('Only staff may add private attachments');
  if (!input.filename.trim() || input.filename.length > 255 || !input.storageKey.trim() || !Number.isInteger(input.byteSize) || input.byteSize < 0 || input.byteSize > 25_000_000) throw new Error('Invalid attachment metadata');
  return getDb().transaction(async (tx) => { const ticket = await ticketFor(tx, companyId, ticketId); if (!canView(ticket, actorUserId, actorRole)) throw new Error('Ticket not found'); if (input.messageId) { const message = (await tx.select().from(ticketMessages).where(and(eq(ticketMessages.id, input.messageId), eq(ticketMessages.ticketId, ticketId))))[0]; if (!message) throw new Error('Message not found'); } const [attachment] = await tx.insert(ticketAttachments).values({ ticketId, messageId: input.messageId ?? null, uploadedBy: actorUserId, filename: input.filename.trim(), contentType: input.contentType.trim(), byteSize: input.byteSize, storageKey: input.storageKey.trim(), visibility: input.visibility }).returning(); await audit(tx, companyId, ticketId, actorUserId, 'ticket.attachment_added', { attachmentId: attachment.id, visibility: input.visibility }); return attachment; });
}
