import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { attachmentBlobs, companies, deliveryJobs, groups, memberships, ticketAttachments, ticketAudit, ticketLinks, ticketMessages, ticketTasks, tickets, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { assertCanWork, visibleTicket, staffRoles } from './access.ts';
export { staffRoles } from './access.ts';
import { ConfigurationError, ConflictError, ForbiddenError, NotFoundError } from '../validation.ts';
import { businessDueAt, ensureTicketSla, getTicketSla, recordHumanResponse, recordTicketChange, routeTicket } from '../sla/service.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';

export type TicketType = 'incident' | 'service_request';
export type TicketStatus = 'open' | 'in_progress' | 'pending' | 'resolved' | 'closed' | 'reopened' | 'cancelled';
export type TicketPriority = 'p1' | 'p2' | 'p3' | 'p4';
export type Visibility = 'public' | 'private';
const isStaff = (role: Role) => staffRoles.includes(role);
export const ticketTransitions: Record<TicketStatus, TicketStatus[]> = {
  open: ['in_progress', 'pending', 'resolved', 'closed', 'cancelled'],
  in_progress: ['pending', 'resolved', 'closed', 'cancelled'],
  pending: ['in_progress', 'resolved', 'closed', 'cancelled'],
  resolved: ['closed', 'reopened'],
  closed: ['reopened'],
  reopened: ['in_progress', 'pending', 'resolved', 'closed', 'cancelled'],
  cancelled: [],
};
export function canTransitionTicket(from: TicketStatus, to: TicketStatus) { return from === to || (ticketTransitions[from] ?? []).includes(to); }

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
  if (!row) throw new NotFoundError('Ticket not found');
  return row;
}
// Explicit requester projection prevents internal fields from appearing as the schema grows.
export function serializeTicket(ticket: typeof tickets.$inferSelect, role: Role) {
  if (isStaff(role)) return ticket;
  const { id, companyId, type, subject, description, requesterId, assigneeId, impact, urgency, priority, status, resolvedAt, closedAt, createdAt, updatedAt, version, resolution, cancellationReason } = ticket;
  return { id, companyId, type, subject, description, requesterId, assigneeId, impact, urgency, priority, status, resolvedAt, closedAt, createdAt, updatedAt, version, resolution, cancellationReason };
}
async function validateGroup(tx: DatabaseExecutor, companyId: string, actorUserId: string, role: Role, groupId?: string | null) {
  if (!groupId) return;
  const [group] = await tx.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.companyId, companyId), eq(groups.active, true)));
  if (!group) throw new NotFoundError('Group not found');
  if (!isStaff(role)) throw new ForbiddenError('Only staff may choose a queue');
  if (group.sensitive && role === 'technician') {
    const member = await companyUser(tx, companyId, actorUserId);
    if (member.membership.groupId !== groupId) throw new NotFoundError('Group not found');
  }
}

export async function createTicket(companyId: string, actorUserId: string, actorRole: Role, input: { type: TicketType; subject: string; description: string; impact: number; urgency: number; assigneeId?: string | null; groupId?: string | null }) {
  if (input.type !== 'incident' && input.type !== 'service_request') throw new Error('Invalid ticket type');
  const subject = textValue(input.subject, 'Subject', 200); const description = textValue(input.description, 'Description'); level(input.impact); level(input.urgency);
  return getDb().transaction(async (tx) => {
    await companyUser(tx, companyId, actorUserId);
    let assigneeId = input.assigneeId ?? null;
    if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Assignee must be a technician or manager'); }
    if (assigneeId && !isStaff(actorRole)) throw new ForbiddenError('Only staff may assign tickets');
    await validateGroup(tx, companyId, actorUserId, actorRole, input.groupId);
    const priority = derivePriority(input.impact, input.urgency);
    const draft = { groupId: input.groupId ?? null, companyId, type: input.type, subject, description, requesterId: actorUserId, assigneeId, impact: input.impact, urgency: input.urgency, priority };
    assigneeId = await routeTicket(tx, companyId, draft);
    if (assigneeId) await assertCanWork(tx, companyId, assigneeId, draft.groupId);
    const [ticket] = await tx.insert(tickets).values({ ...draft, assigneeId }).returning();
    await ensureTicketSla(tx, companyId, ticket);
    await audit(tx, companyId, ticket.id, actorUserId, 'ticket.created', { type: input.type, priority: ticket.priority });
    return serializeTicket(ticket, actorRole);
  });
}

export async function listTickets(companyId: string, actorUserId: string, actorRole: Role, status?: TicketStatus) {
  const { queryTickets } = await import('./queries.ts');
  return (await queryTickets(companyId, actorUserId, actorRole, { status })).tickets;
}

export async function getTicket(companyId: string, actorUserId: string, actorRole: Role, ticketId: string) {
  const ticket = await visibleTicket(getDb(), companyId, actorUserId, actorRole, ticketId);
  const [messages, tasks, links, attachments] = await Promise.all([
    getDb().select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticketId), isStaff(actorRole) ? undefined : eq(ticketMessages.visibility, 'public'))).orderBy(asc(ticketMessages.createdAt)),
    isStaff(actorRole) ? getDb().select().from(ticketTasks).where(eq(ticketTasks.ticketId, ticketId)).orderBy(asc(ticketTasks.createdAt)) : Promise.resolve([]),
    getDb().select().from(ticketLinks).where(or(eq(ticketLinks.ticketId, ticketId), eq(ticketLinks.linkedTicketId, ticketId))),
    getDb().select({ attachment: ticketAttachments, messageVisibility: ticketMessages.visibility }).from(ticketAttachments).leftJoin(ticketMessages, eq(ticketMessages.id, ticketAttachments.messageId)).where(eq(ticketAttachments.ticketId, ticketId)).orderBy(asc(ticketAttachments.createdAt)),
  ]);
  const visibleLinks = [];
  for (const link of links) {
    try { await visibleTicket(getDb(), companyId, actorUserId, actorRole, link.ticketId === ticketId ? link.linkedTicketId : link.ticketId); visibleLinks.push({ id: link.id, ticketId: link.ticketId, linkedTicketId: link.linkedTicketId, relation: link.relation }); } catch { /* Omit restricted links entirely. */ }
  }
  const candidates = await getDb().select({ id: tickets.id }).from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.majorIncidentId, ticketId)));
  const children = [];
  for (const child of candidates) { try { const row = await visibleTicket(getDb(), companyId, actorUserId, actorRole, child.id); children.push({ id: row.id, subject: row.subject, status: row.status }); } catch { /* No restricted child identifiers or counts. */ } }
  const [assignee, group, sla] = await Promise.all([ticket.assigneeId ? getDb().select({ name: users.name }).from(users).where(eq(users.id, ticket.assigneeId)).then((r) => r[0]?.name ?? null) : null, ticket.groupId ? getDb().select({ name: groups.name }).from(groups).where(eq(groups.id, ticket.groupId)).then((r) => r[0]?.name ?? null) : null, getTicketSla(companyId, actorUserId, actorRole, ticketId)]);
  return { ticket: { ...serializeTicket(ticket, actorRole), assigneeName: assignee, groupName: group, sla: sla ? { responseDueAt: businessDueAt(new Date(ticket.createdAt), sla.snapshot.firstResponseTargetSeconds, sla.policy.timezone, sla.policy.workingHours as import('../sla/service.ts').WorkingHours).toISOString(), resolutionDueAt: businessDueAt(new Date(ticket.createdAt), sla.snapshot.resolutionTargetSeconds, sla.policy.timezone, sla.policy.workingHours as import('../sla/service.ts').WorkingHours).toISOString(), responseBreached: sla.snapshot.responseBreached, resolutionBreached: sla.snapshot.resolutionBreached, paused: sla.snapshot.paused } : null }, messages: messages.map(({ id, body, visibility, createdAt, authorUserId }) => ({ id, body, visibility, createdAt, authorUserId })), tasks, links: visibleLinks, children, attachments: attachments.filter((row) => isStaff(actorRole) || (row.attachment.visibility === 'public' && row.messageVisibility !== 'private')).map(({ attachment: a }) => ({ id: a.id, filename: a.filename, contentType: a.contentType, byteSize: a.byteSize, visibility: a.visibility, createdAt: a.createdAt })) };
}

export async function updateTicket(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, input: { version: number; status?: TicketStatus; impact?: number; urgency?: number; assigneeId?: string | null; majorIncidentId?: string | null; groupId?: string | null; resolution?: string; cancellationReason?: string }) {
  if (!Number.isInteger(input.version)) throw new Error('Ticket version is required');
  if (!isStaff(actorRole) && (!['reopened', 'cancelled'].includes(input.status ?? '') || input.impact !== undefined || input.urgency !== undefined || input.assigneeId !== undefined || input.majorIncidentId !== undefined || input.groupId !== undefined || input.resolution !== undefined)) throw new ForbiddenError('Only staff may update tickets');
  if (input.status && !(input.status in ticketTransitions)) throw new Error('Invalid status');
  if (input.majorIncidentId === ticketId) throw new Error('A ticket cannot be its own major incident');
  return getDb().transaction(async (tx) => {
    if (input.majorIncidentId !== undefined) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${companyId + ':major-incidents'}))`);
    const current = await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId, true);
    if (current.version !== input.version) throw new ConflictError('Ticket was changed by someone else; reload before retrying');
    if (input.status === 'cancelled' && current.type !== 'service_request') throw new Error('Only eligible service requests can be cancelled');
    if (input.status === 'cancelled' && !['open', 'pending', 'in_progress', 'reopened'].includes(current.status)) throw new Error('Request is no longer eligible for cancellation');
    await validateGroup(tx, companyId, actorUserId, actorRole, input.groupId);
    if (input.status && !canTransitionTicket(current.status, input.status)) throw new Error(`Cannot change ticket status from ${current.status} to ${input.status}`);
    const impact = input.impact ?? current.impact; const urgency = input.urgency ?? current.urgency; level(impact); level(urgency);
    const assigneeId = input.assigneeId === undefined ? current.assigneeId : input.assigneeId;
    if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Assignee must be a technician or manager'); }
    if (assigneeId) await assertCanWork(tx, companyId, assigneeId, input.groupId === undefined ? current.groupId : input.groupId);
    if (input.majorIncidentId) { const major = await visibleTicket(tx, companyId, actorUserId, actorRole, input.majorIncidentId);
      if (current.type !== 'incident' || major.type !== 'incident') throw new Error('Major incidents may group only incidents');
      const children = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.majorIncidentId, ticketId)).limit(1); if (children.length) throw new Error('A major incident with children cannot become a child'); if (major.majorIncidentId) throw new Error('A linked child ticket cannot be used as a major incident'); }
    const status = input.status ?? current.status; const now = new Date();
    const resolution = input.resolution === undefined ? current.resolution : textValue(input.resolution, 'Resolution', 5000);
    if (['resolved', 'closed'].includes(status) && !resolution) throw new Error('Resolution details are required');
    const cancellationReason = status === 'cancelled' ? textValue(input.cancellationReason, 'Cancellation reason', 500) : current.cancellationReason;
    const majorIncidentId = input.majorIncidentId === undefined ? current.majorIncidentId : input.majorIncidentId;
    const [updated] = await tx.update(tickets).set({ groupId: input.groupId === undefined ? current.groupId : input.groupId, resolution, cancellationReason, impact, urgency, priority: derivePriority(impact, urgency), status, assigneeId, majorIncidentId, resolvedAt: ['resolved', 'closed'].includes(status) ? current.resolvedAt ?? now : null, closedAt: status === 'closed' ? current.closedAt ?? now : null, version: current.version + 1, updatedAt: now }).where(and(eq(tickets.id, ticketId), eq(tickets.companyId, companyId), eq(tickets.version, input.version))).returning();
    if (!updated) throw new ConflictError('Ticket was changed by someone else; reload before retrying');
    await recordTicketChange(tx, companyId, updated, current);
    await audit(tx, companyId, ticketId, actorUserId, 'ticket.updated', { status, impact, urgency, assigneeId, majorIncidentId }); return serializeTicket(updated, actorRole);
  });
}

export async function addMessage(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, body: string, visibility: Visibility, idempotencyKey?: string) {
  const clean = textValue(body, 'Message'); if (visibility === 'private' && !isStaff(actorRole)) throw new ForbiddenError('Only staff may add private notes');
  return getDb().transaction(async (tx) => {
    const ticket = await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId, true);
    if (!isStaff(actorRole) && visibility !== 'public') throw new ForbiddenError('Only staff may add private notes');
    if (!isStaff(actorRole) && ticket.requesterId !== actorUserId) throw new NotFoundError('Ticket not found');
    if (idempotencyKey) { const existing = (await tx.select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.idempotencyKey, idempotencyKey))))[0]; if (existing) { if (existing.authorUserId !== actorUserId || existing.visibility !== visibility || existing.body !== clean) throw new ConflictError('Reply key already used'); return existing; } }
    const [message] = await tx.insert(ticketMessages).values({ ticketId, authorUserId: actorUserId, body: clean, visibility, idempotencyKey }).returning();
    if (visibility === 'public' && isStaff(actorRole)) {
      if (actorUserId !== ticket.requesterId) await recordHumanResponse(tx, companyId, ticketId);
      if (actorUserId !== ticket.requesterId) {
        const [requester] = await tx.select({ email: users.email }).from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, ticket.requesterId), eq(memberships.active, true), eq(users.active, true)));
        if (requester) {
          const [company] = await tx.select({ slug: companies.slug }).from(companies).where(eq(companies.id, companyId));
          const inbound = process.env.MAIL_INBOUND_ADDRESS?.trim() ?? '';
          const at = inbound.lastIndexOf('@');
          const inboundConfigured = Boolean(inbound) && at > 0 && at < inbound.length - 1 && !/\s/.test(inbound) && inbound.indexOf('@') === at;
          if (inbound && !inboundConfigured) throw new ConfigurationError('Mail configuration error: MAIL_INBOUND_ADDRESS must be a valid email address');
          if (!company) throw new ConfigurationError('Mail configuration error: company reply address is unavailable');
          const replyTo = inboundConfigured ? `${inbound.slice(0, at)}+${company.slug}@${inbound.slice(at + 1)}`.toLowerCase() : undefined;
          const fromDomain = process.env.EMAIL_FROM?.split('@').at(-1) || (inboundConfigured ? inbound.slice(at + 1) : 'relay.local');
          const messageId = `<${randomUUID()}@${fromDomain}>`;
          const text = replyTo ? clean : `${clean}\n\nPlease reply in Relay to continue this conversation.`;
          const [queued] = await queueMail(tx, companyId, 'ticket_reply', `reply:${message.id}`, {
            email: requester.email, subject: `[ticket:${ticketId}] ${ticket.subject}`,
            preview: 'The service desk replied to your ticket.', text, messageId, ticketId, companySlug: company.slug,
            ...(replyTo ? { replyTo } : { actionUrl: `${publicOrigin()}/tickets/${ticketId}`, actionLabel: 'Open ticket' }),
          });
          if (queued) await tx.update(deliveryJobs).set({ outboundMessageId: messageId, ticketId }).where(eq(deliveryJobs.id, queued.id));
        }
      }
    }
    await audit(tx, companyId, ticketId, actorUserId, visibility === 'private' ? 'ticket.private_note_added' : 'ticket.reply_added', {}); return message;
  });
}

export async function addTask(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, title: string, assigneeId?: string | null, idempotencyKey?: string) {
  if (!isStaff(actorRole)) throw new ForbiddenError('Only staff may create tasks'); const clean = textValue(title, 'Task title', 200);
  return getDb().transaction(async (tx) => { await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId, true); if (assigneeId) { const assignee = await companyUser(tx, companyId, assigneeId); if (!isStaff(assignee.membership.role as Role)) throw new Error('Task assignee must be staff'); } if (idempotencyKey) { const existing = (await tx.select().from(ticketTasks).where(and(eq(ticketTasks.ticketId, ticketId), eq(ticketTasks.idempotencyKey, idempotencyKey))))[0]; if (existing) return existing; } const [task] = await tx.insert(ticketTasks).values({ ticketId, title: clean, assigneeId: assigneeId ?? null, idempotencyKey }).returning(); await audit(tx, companyId, ticketId, actorUserId, 'ticket.task_added', { taskId: task.id }); return task; });
}

export async function linkTickets(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, linkedTicketId: string, relation: 'related' | 'duplicate') {
  if (!isStaff(actorRole)) throw new ForbiddenError('Only staff may link tickets'); if (ticketId === linkedTicketId) throw new Error('A ticket cannot link to itself');
  return getDb().transaction(async (tx) => { await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId, true); await visibleTicket(tx, companyId, actorUserId, actorRole, linkedTicketId); const existing = (await tx.select().from(ticketLinks).where(and(eq(ticketLinks.ticketId, ticketId), eq(ticketLinks.linkedTicketId, linkedTicketId), eq(ticketLinks.relation, relation))))[0]; if (existing) return existing; const [link] = await tx.insert(ticketLinks).values({ ticketId, linkedTicketId, relation, createdBy: actorUserId }).returning(); await audit(tx, companyId, ticketId, actorUserId, 'ticket.linked', { linkedTicketId, relation }); return link; });
}

const MAX_ATTACHMENT_BYTES = 25_000_000;
const sha256Hex = (content: Buffer) => createHash('sha256').update(content).digest('hex');

export async function addAttachment(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, input: { filename: string; contentType: string; bytes: Uint8Array; visibility: Visibility; messageId?: string | null }) {
  const filename = input.filename.replace(/[\\/\r\n\0]/g, '_').trim();
  if (!filename || filename.length > 255) throw new Error('Attachment filename is required');
  if (!input.bytes.byteLength || input.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('Attachment must be between 1 byte and 25 MB');
  if (input.visibility !== 'public' && input.visibility !== 'private') throw new Error('Invalid attachment visibility');
  if (!isStaff(actorRole) && input.visibility !== 'public') throw new ForbiddenError('Only staff may add private attachments');
  const contentType = /^[\w.+-]+\/[\w.+-]+$/.test(input.contentType.trim()) ? input.contentType.trim().toLowerCase() : 'application/octet-stream';
  const content = Buffer.from(input.bytes); const sha256 = sha256Hex(content);
  return getDb().transaction(async (tx) => {
    await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId);
    let visibility = input.visibility;
    if (input.messageId) {
      const message = (await tx.select().from(ticketMessages).where(and(eq(ticketMessages.id, input.messageId), eq(ticketMessages.ticketId, ticketId))))[0];
    if (!message || (!isStaff(actorRole) && message.visibility !== 'public')) throw new NotFoundError('Message not found');
      if (message.visibility === 'private') visibility = 'private';
    }
    const [attachment] = await tx.insert(ticketAttachments).values({ ticketId, messageId: input.messageId ?? null, uploadedBy: actorUserId, filename, contentType, byteSize: content.byteLength, storageKey: `tickets/${ticketId}/${randomUUID()}`, visibility }).returning();
    await tx.insert(attachmentBlobs).values({ attachmentId: attachment.id, content: content.toString('base64'), sha256 });
    await audit(tx, companyId, ticketId, actorUserId, 'ticket.attachment_added', { attachmentId: attachment.id, visibility, sha256 }); return { ...attachment, sha256 };
  });
}

export async function readAttachment(companyId: string, actorUserId: string, actorRole: Role, ticketId: string, attachmentId: string) {
  await visibleTicket(getDb(), companyId, actorUserId, actorRole, ticketId);
  const row = (await getDb().select({ attachment: ticketAttachments, messageVisibility: ticketMessages.visibility, blob: attachmentBlobs }).from(ticketAttachments).leftJoin(ticketMessages, eq(ticketMessages.id, ticketAttachments.messageId)).leftJoin(attachmentBlobs, eq(attachmentBlobs.attachmentId, ticketAttachments.id)).where(and(eq(ticketAttachments.id, attachmentId), eq(ticketAttachments.ticketId, ticketId))))[0];
  if (!row || (!isStaff(actorRole) && (row.attachment.visibility !== 'public' || row.messageVisibility === 'private'))) throw new NotFoundError('Attachment not found');
  if (!row.blob) throw new Error('Attachment content is unavailable');
  const content = Buffer.from(row.blob.content, 'base64');
  if (sha256Hex(content) !== row.blob.sha256) throw new Error('Attachment failed its integrity check');
  return { attachment: row.attachment, content, sha256: row.blob.sha256 };
}

export async function updateTask(companyId: string, actorUserId: string, role: Role, ticketId: string, taskId: string, status: 'open' | 'in_progress' | 'completed' | 'cancelled') {
  if (!isStaff(role)) throw new ForbiddenError('Only staff may update tasks');
  if (!['open', 'in_progress', 'completed', 'cancelled'].includes(status)) throw new Error('Invalid staff task update');
  return getDb().transaction(async (tx) => {
    await visibleTicket(tx, companyId, actorUserId, role, ticketId, true);
    const [task] = await tx.update(ticketTasks).set({ status, updatedAt: new Date() }).where(and(eq(ticketTasks.id, taskId), eq(ticketTasks.ticketId, ticketId))).returning();
    if (!task) throw new NotFoundError('Task not found');
    await audit(tx, companyId, ticketId, actorUserId, 'ticket.task_updated', { taskId, status }); return task;
  });
}
