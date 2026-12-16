import { and, eq, inArray, or } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { deliveryAttempts, deliveryJobs, mailboxMessages, ticketAudit, ticketMessages, tickets, users, memberships } from '../../db/schema.ts';
import { managedRequestRejectedDetail, queueMail, seal, unseal } from '../jobs/queue.ts';
import { visibleTicket } from '../tickets/access.ts';
import { createTicketInTransaction, staffRoles } from '../tickets/service.ts';
import { recordHumanResponse } from '../sla/service.ts';
import type { Role } from '../auth/authorization.ts';
import { ConflictError, ForbiddenError, NotFoundError } from '../validation.ts';

export class InboundMessageError extends Error {}
export function senderAddress(sender: string) {
  const match = sender.match(/<([^<>\s]+@[^<>\s]+)>\s*$/);
  return (match?.[1] ?? sender).trim().toLowerCase();
}

// RFC 3834: automatic and bulk/list traffic must never open or update tickets.
export function loopSuppressed(headers: Record<string,string> = {}, sender = '') {
  const h = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value.trim().toLowerCase()]));
  const autoSubmitted = h['auto-submitted'];
  return h['x-relay-loop'] === 'true' || h['x-relay-generated'] === 'true' ||
    (autoSubmitted !== undefined && autoSubmitted !== 'no') ||
    ['bulk', 'junk', 'list', 'auto_reply'].includes(h.precedence ?? '') || senderAddress(sender).endsWith('@relay.local');
}

async function activeSender(tx: DatabaseExecutor, companyId: string, email: string) {
  const [sender] = await tx.select({ id: users.id, role: memberships.role }).from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(users.email, email), eq(memberships.companyId, companyId), eq(users.active, true), eq(memberships.active, true)));
  return sender;
}

type InboundMail = {
  messageId: string; sender: string; subject: string; body: string; inReplyTo?: string;
  references?: string | string[]; headers?: Record<string,string>; receivedAt?: Date;
  ticketAlias?: string | null; truncated?: boolean;
};

async function ticketForMailThread(tx: DatabaseExecutor, companyId: string, input: InboundMail) {
  const references = Array.isArray(input.references) ? input.references : [input.references];
  const headers = [input.inReplyTo, ...references].filter(Boolean).join(' ');
  const ids = [...new Set(headers.match(/<[^<>\s]+>|[^\s<>]+/g) ?? [])].slice(0, 200);
  const providerIds = ids.map(id => id.replace(/^<|>$/g, '').split('@')[0]);
  const outbound = ids.length ? await tx.select({ ticketId: deliveryJobs.ticketId }).from(deliveryJobs)
    .where(and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.kind, 'ticket_reply'),
      or(inArray(deliveryJobs.outboundMessageId, ids),
        and(eq(deliveryJobs.status, 'accepted'), inArray(deliveryJobs.providerId, providerIds))))) : [];
  const subject = input.subject.match(/\[ticket:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i)?.[1]?.toLowerCase();
  const candidates = new Set([input.ticketAlias, subject, ...outbound.map(row => row.ticketId)].filter(Boolean));
  if (candidates.size > 1) throw new InboundMessageError('Message references multiple Relay tickets');
  return [...candidates][0];
}

export async function ingestInbound(companyId: string, input: InboundMail) {
  return getDb().transaction((tx) => ingestInboundInTransaction(tx, companyId, input));
}

export async function ingestInboundInTransaction(tx: DatabaseExecutor, companyId: string, input: InboundMail) {
  if (!input.messageId.trim() || !input.sender.trim() || !input.subject.trim() || !input.body.trim() || input.truncated) {
    throw new InboundMessageError('A complete messageId, sender, subject and body are required');
  }
  if (loopSuppressed(input.headers, input.sender)) return { suppressed: true };
  const email = senderAddress(input.sender);
  const sender = await activeSender(tx, companyId, email);
  if (!sender) throw new InboundMessageError('Inbound sender is not an active company member');
  const role = sender.role as Role;
  const thread = await ticketForMailThread(tx, companyId, input);
  const ticket = thread ? await visibleTicket(tx, companyId, sender.id, role, thread, true) : undefined;
  if (ticket && ticket.requesterId !== sender.id && !staffRoles.includes(role)) {
    throw new InboundMessageError('Sender may not reply to this ticket');
  }
  if (!ticket && (input.subject.length > 200 || input.body.length > 5000)) {
    throw new InboundMessageError('Incoming request exceeds Relay’s ticket field limits');
  }

  const [mail] = await tx.insert(mailboxMessages).values({
    companyId, messageId: input.messageId, sender: email, subject: input.subject, body: input.body,
    ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}),
  }).onConflictDoNothing({ target: [mailboxMessages.companyId, mailboxMessages.messageId] }).returning();
  if (!mail) {
    const [message] = await tx.select().from(mailboxMessages)
      .where(and(eq(mailboxMessages.companyId, companyId), eq(mailboxMessages.messageId, input.messageId)));
    return { duplicate: true, message };
  }

  const ticketId = ticket?.id ?? (await createTicketInTransaction(tx, companyId, sender.id, 'requester', {
    type: 'incident', subject: input.subject, description: input.body, impact: 3, urgency: 3,
  })).id;

  let ticketMessageId: string | undefined;
  if (ticket) {
    const [message] = await tx.insert(ticketMessages).values({
      ticketId, authorUserId: sender.id, body: input.body.trim(), visibility: 'public',
      idempotencyKey: `mail:${input.messageId}`,
    }).returning();
    ticketMessageId = message.id;
    if (sender.id !== ticket.requesterId) await recordHumanResponse(tx, companyId, ticketId);
    await tx.insert(ticketAudit).values({ companyId, ticketId, actorUserId: sender.id, action: 'ticket.reply_added',
      details: { via: 'email', messageId: input.messageId } });
  }

  if (!ticket || sender.id === ticket.requesterId) {
    await queueMail(tx, companyId, 'auto_receipt', `auto-receipt:${input.messageId}`, {
      email, subject: `We received your message about ticket ${ticketId}`,
      preview: ticket ? 'Relay added your reply to the ticket.' : 'The service desk opened a ticket for your request.',
      text: ticket ? `Your message was added to ticket ${ticketId}. Relay support will follow up there.`
        : `Your request was received as ticket ${ticketId}. Relay support will follow up there.`,
    });
  }
  const [message] = await tx.update(mailboxMessages).set({ ticketId }).where(eq(mailboxMessages.id, mail.id)).returning();
  return { message, ticketId, ticketMessageId };
}
type OutboundInput = {
  toAddress: string; subject: string; body: string; ticketId?: string | null; idempotencyKey: string;
};

async function reauthorizeLegacyMail(tx: DatabaseExecutor, job: typeof deliveryJobs.$inferSelect | undefined,
  recipientUserId: string, input: OutboundInput) {
  const conflict = new ConflictError('No matching unsent legacy staff message can be reauthorized');
  if (job?.kind !== 'ticket_reply' || (job.ticketId && job.ticketId !== input.ticketId)) throw conflict;
  if (job.managedClaim || job.managedReceiptSeen || job.providerId !== null || job.outboundMessageId !== null) throw conflict;
  if (!['pending', 'held', 'not_configured', 'failed'].includes(job.status)) throw conflict;

  let stored: unknown;
  try { stored = unseal(job.payload); }
  catch { throw conflict; }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw conflict;
  const payload = stored as Record<string, unknown>;
  if (payload.recipientUserId !== undefined || payload.toAddress !== input.toAddress ||
      payload.subject !== input.subject || payload.body !== input.body ||
      (payload.ticketId ?? null) !== (input.ticketId ?? null)) throw conflict;

  // The job is locked while we read its history. A format rejection only rules
  // out acceptance for that attempt, so every earlier attempt must also be safe.
  const history = await tx.select({ status: deliveryAttempts.status, detail: deliveryAttempts.detail })
    .from(deliveryAttempts).where(eq(deliveryAttempts.jobId, job.id));
  const submissions = history.filter(({ status }) => !['held', 'not_configured', 'qa_blocked'].includes(status));
  if (job.managedRequest === null) {
    if (job.status === 'failed' || job.attempts !== 0 || submissions.length !== 0) throw conflict;
  } else if (submissions.length < Math.max(1, job.attempts) ||
      submissions.some(({ status, detail }) => status !== 'failed' || detail !== managedRequestRejectedDetail)) {
    throw conflict;
  }

  // Keep the original job ID and frozen request for the provider retry.
  const [updated] = await tx.update(deliveryJobs).set({
    payload: seal({ ...payload, recipientUserId }), status: 'pending', attempts: 0, nextAt: new Date(), lastError: null,
  }).where(eq(deliveryJobs.id, job.id)).returning();
  if (!updated) throw conflict;
  return updated;
}

async function queueOutbound(tx: DatabaseExecutor, companyId: string, recipientUserId: string, input: OutboundInput,
  reauthorizeLegacy?: boolean) {
  if (!input.toAddress.includes('@') || !input.idempotencyKey) throw new Error('Valid recipient and idempotency key are required');
  const jobKey = and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.eventKey, input.idempotencyKey));
  const query = tx.select().from(deliveryJobs).where(jobKey);
  if (reauthorizeLegacy) {
    const [existing] = await query.for('update');
    const job = await reauthorizeLegacyMail(tx, existing, recipientUserId, input);
    return { ...job, ...input };
  }
  const [existing] = await query;
  if (existing) return { ...existing, ...input };
  const [queued] = await queueMail(tx, companyId, 'ticket_reply', input.idempotencyKey, {
    toAddress: input.toAddress, recipientUserId, subject: input.subject, body: input.body,
    preview: 'A message from your Relay service desk.', ticketId: input.ticketId ?? null,
  });
  const [job] = await tx.select().from(deliveryJobs).where(queued ? eq(deliveryJobs.id, queued.id) : jobKey);
  return { ...job, ...input };
}
// Staff-only: the recipient always comes from Relay's own records, never from the client.
export async function queueStaffEmail(companyId: string, actorUserId: string, actorRole: Role, input: {
  ticketId?: string | null; userId?: string | null; subject: string; body: string; idempotencyKey: string;
  reauthorizeLegacy?: boolean;
}) {
  if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may send email');
  if (!input.subject.trim() || !input.body.trim()) throw new Error('Subject and body are required');
  if (!input.ticketId && !input.userId) throw new Error('A ticket or recipient is required');
  if (input.reauthorizeLegacy && !input.userId) throw new Error('Select a recipient to reauthorize legacy mail');
  return getDb().transaction(async (tx) => {
    const ticket = input.ticketId ? await visibleTicket(tx, companyId, actorUserId, actorRole, input.ticketId) : null;
    const recipientId = input.userId ?? ticket!.requesterId;
    const [recipient] = await tx.select({ id: users.id, email: users.email }).from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(users.id, recipientId), eq(memberships.companyId, companyId), eq(users.active, true), eq(memberships.active, true)));
    if (!recipient) throw new Error('Recipient is not an active company member');
    const email = await queueOutbound(tx, companyId, recipient.id, {
      toAddress: recipient.email, subject: input.subject.trim(), body: input.body.trim(),
      ticketId: ticket?.id ?? null, idempotencyKey: input.idempotencyKey,
    }, input.reauthorizeLegacy);
    if (ticket) await tx.insert(ticketAudit).values({ companyId, ticketId: ticket.id, actorUserId, action: 'ticket.email_queued', details: { outboundEmailId: email.id } });
    return email;
  });
}
export async function markDeliveryAttempt() { throw new Error('Manual delivery state changes are disabled; use the authenticated jobs worker'); }
