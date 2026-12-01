import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { companies, deliveryJobs, mailboxMessages, ticketAudit, ticketMessages, tickets, users, memberships } from '../../db/schema.ts';
import { queueMail } from '../jobs/queue.ts';
import { visibleTicket } from '../tickets/access.ts';
import { createTicket, staffRoles } from '../tickets/service.ts';
import { recordHumanResponse } from '../sla/service.ts';
import type { Role } from '../auth/authorization.ts';
import { ForbiddenError, NotFoundError } from '../validation.ts';
const lowerHeaders = (headers: Record<string,string> = {}) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().toLowerCase()]));
export function senderAddress(sender: string) { const match = sender.match(/<([^<>\s]+@[^<>\s]+)>\s*$/); return (match?.[1] ?? sender).trim().toLowerCase(); }
const digest = (value: string) => createHash('sha256').update(value).digest();
// Inbound mail is refused unless MAIL_INGEST_TOKEN is configured and presented as a bearer token.
export function inboundAuthStatus(authorization: string | null, token: string | undefined) { if (!token) return 503; return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${token}`)) ? null : 401; }
// RFC 3834: anything automatic (Auto-Submitted other than "no") or bulk/list traffic must never open or update tickets.
export function loopSuppressed(headers: Record<string,string> = {}, sender='') { const h = lowerHeaders(headers); const autoSubmitted = h['auto-submitted']; return h['x-relay-loop']==='true' || h['x-relay-generated']==='true' || (autoSubmitted !== undefined && autoSubmitted !== 'no') || ['bulk', 'junk', 'list', 'auto_reply'].includes(h['precedence'] ?? '') || senderAddress(sender).endsWith('@relay.local'); }
async function activeSender(tx: DatabaseExecutor, companyId: string, email: string) { return (await tx.select({ id: users.id, role: memberships.role }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(users.email, email), eq(memberships.companyId, companyId), eq(users.active, true), eq(memberships.active, true))))[0]; }
export function retryState(attempts:number, max=3) { return attempts >= max ? {state:'failed', nextAttemptAt:null} : {state:'queued', nextAttemptAt:new Date(Date.now()+Math.min(3600000, 2 ** attempts * 60000))}; }
export function companyAddress(slug:string, configured=process.env.MAIL_INBOUND_ADDRESS??'') { const at=configured.lastIndexOf('@'); if(at<1) throw new Error('MAIL_INBOUND_ADDRESS must be a valid email address'); return `${configured.slice(0,at)}+${slug}@${configured.slice(at+1)}`.toLowerCase(); }
export async function resolveInboundCompany(to:string, configured=process.env.MAIL_INBOUND_ADDRESS??'') { const email=senderAddress(to); const at=configured.lastIndexOf('@'); if(at<1) throw new Error('Inbound mail is not configured'); const [local]=email.split('@'); const base=configured.slice(0,at).toLowerCase(); if(!local.startsWith(`${base}+`)||email.split('@')[1]!==configured.slice(at+1).toLowerCase()) throw new Error('Unknown inbound company address'); const slug=local.slice(base.length+1); const [company]=await getDb().select({id:companies.id}).from(companies).where(eq(companies.slug,slug)); if(!company) throw new Error('Unknown inbound company address'); return company.id; }
export async function ingestInbound(companyId:string, input:{messageId:string;sender:string;subject:string;body:string;inReplyTo?:string;references?:string|string[];headers?:Record<string,string>}) {
  if (!input.messageId || !input.sender || !input.subject || !input.body.trim()) throw new Error('messageId, sender, subject and body are required');
  if (loopSuppressed(input.headers,input.sender)) return {suppressed:true};
  const email = senderAddress(input.sender); const refs=[input.inReplyTo,...(Array.isArray(input.references)?input.references:[input.references??''])].filter(Boolean).flatMap((value)=>String(value).match(/<[^<>]+>/g)??[String(value)]); let threadTicketId:string|undefined; if(refs.length){const [outbound]=await getDb().select({ticketId:deliveryJobs.ticketId}).from(deliveryJobs).where(and(eq(deliveryJobs.companyId,companyId),eq(deliveryJobs.kind,'ticket_reply'),inArray(deliveryJobs.outboundMessageId,refs))).limit(1);threadTicketId=outbound?.ticketId??undefined;} const match = input.subject.match(/\[ticket:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i); const ticketId=threadTicketId??match?.[1]?.toLowerCase();
  if (ticketId) return getDb().transaction(async (tx) => {
    const [row] = await tx.insert(mailboxMessages).values({companyId,messageId:input.messageId,sender:email,subject:input.subject,body:input.body}).onConflictDoNothing({ target: [mailboxMessages.companyId, mailboxMessages.messageId] }).returning();
    if (!row) return {duplicate:true,message:(await tx.select().from(mailboxMessages).where(and(eq(mailboxMessages.companyId,companyId),eq(mailboxMessages.messageId,input.messageId))))[0]};
    const ticket = (await tx.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.companyId, companyId))))[0]; if (!ticket) throw new NotFoundError('Ticket not found');
    const sender = await activeSender(tx, companyId, email); const staff = !!sender && staffRoles.includes(sender.role as Role);
    if (!sender || (sender.id !== ticket.requesterId && !staff)) throw new Error('Sender may not reply to this ticket');
    await visibleTicket(tx, companyId, sender.id, sender.role as Role, ticket.id, true);
    const [message] = await tx.insert(ticketMessages).values({ ticketId: ticket.id, authorUserId: sender.id, body: input.body.trim(), visibility: 'public', idempotencyKey: `mail:${input.messageId}` }).returning();
    if (sender.id !== ticket.requesterId) await recordHumanResponse(tx, companyId, ticket.id);
    await tx.insert(ticketAudit).values({ companyId, ticketId: ticket.id, actorUserId: sender.id, action: 'ticket.reply_added', details: { via: 'email', messageId: input.messageId } });
    if(sender.id===ticket.requesterId) await queueMail(tx,companyId,'auto_receipt',`auto-receipt:${input.messageId}`,{email,subject:`We received your message about ticket ${ticket.id}`,preview:'Relay added your reply to the ticket.',text:`Your message was added to ticket ${ticket.id}. Relay support will follow up there.`});
    const [linked] = await tx.update(mailboxMessages).set({ ticketId: ticket.id }).where(eq(mailboxMessages.id, row.id)).returning(); return {message:linked,ticketId:ticket.id,ticketMessageId:message.id};
  });
  const sender = await activeSender(getDb(), companyId, email); if(!sender) throw new Error('Inbound sender is not an active company member');
  // Claim the Message-ID first so concurrent deliveries of the same email cannot open two tickets.
  const [claimed] = await getDb().insert(mailboxMessages).values({companyId,messageId:input.messageId,sender:email,subject:input.subject,body:input.body}).onConflictDoNothing({ target: [mailboxMessages.companyId, mailboxMessages.messageId] }).returning();
  if (!claimed) return {duplicate:true,message:(await getDb().select().from(mailboxMessages).where(and(eq(mailboxMessages.companyId,companyId),eq(mailboxMessages.messageId,input.messageId))))[0]};
  try { const t = await createTicket(companyId, sender.id, 'requester' as Role, {type:'incident',subject:input.subject,description:input.body,impact:3,urgency:3}); await getDb().transaction(async(tx)=>{await tx.update(mailboxMessages).set({ticketId:t.id}).where(eq(mailboxMessages.id,claimed.id));await queueMail(tx,companyId,'auto_receipt',`auto-receipt:${input.messageId}`,{email,subject:`We received your message about ticket ${t.id}`,preview:'The service desk opened a ticket for your request.',text:`Your request was received as ticket ${t.id}. Relay support will follow up there.`});}); const [row] = await getDb().select().from(mailboxMessages).where(eq(mailboxMessages.id,claimed.id)); return {message:row,ticketId:t.id}; }
  catch (error) { await getDb().delete(mailboxMessages).where(eq(mailboxMessages.id, claimed.id)); throw error; }
}
async function queueOutbound(tx: DatabaseExecutor, companyId:string,input:{toAddress:string;subject:string;body:string;ticketId?:string|null;idempotencyKey:string}) { if (!input.toAddress.includes('@') || !input.idempotencyKey) throw new Error('Valid recipient and idempotency key are required'); const [existing] = await tx.select().from(deliveryJobs).where(and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.eventKey, input.idempotencyKey))); if (existing) return { ...existing, ...input }; const [queued] = await queueMail(tx, companyId, 'ticket_reply', input.idempotencyKey, { toAddress: input.toAddress, subject: input.subject, body: input.body, preview: 'A message from your Relay service desk.', ticketId: input.ticketId ?? null }); const job = queued ? (await tx.select().from(deliveryJobs).where(eq(deliveryJobs.id, queued.id)))[0] : (await tx.select().from(deliveryJobs).where(and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.eventKey, input.idempotencyKey))))[0]; return { ...job, ...input }; }
// Staff-only: the recipient always comes from Relay's own records, never from the client.
export async function queueStaffEmail(companyId:string,actorUserId:string,actorRole:Role,input:{ticketId?:string|null;userId?:string|null;subject:string;body:string;idempotencyKey:string}) {
  if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may send email'); if (!input.subject.trim() || !input.body.trim()) throw new Error('Subject and body are required'); if (!input.ticketId && !input.userId) throw new Error('A ticket or recipient is required');
  return getDb().transaction(async (tx) => {
    const ticket = input.ticketId ? (await tx.select().from(tickets).where(and(eq(tickets.id, input.ticketId), eq(tickets.companyId, companyId))))[0] : null; if (input.ticketId && !ticket) throw new NotFoundError('Ticket not found');
    if (ticket) await visibleTicket(tx, companyId, actorUserId, actorRole, ticket.id);
    const recipientId = input.userId ?? ticket!.requesterId;
    const recipient = (await tx.select({ email: users.email }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(users.id, recipientId), eq(memberships.companyId, companyId), eq(users.active, true), eq(memberships.active, true))))[0]; if (!recipient) throw new Error('Recipient is not an active company member');
    const email = await queueOutbound(tx, companyId, { toAddress: recipient.email, subject: input.subject.trim(), body: input.body.trim(), ticketId: ticket?.id ?? null, idempotencyKey: input.idempotencyKey });
    if (ticket) await tx.insert(ticketAudit).values({ companyId, ticketId: ticket.id, actorUserId, action: 'ticket.email_queued', details: { outboundEmailId: email.id } });
    return email;
  });
}
export async function markDeliveryAttempt() { throw new Error('Manual delivery state changes are disabled; use the authenticated jobs worker'); }
