import { and, eq, sql } from 'drizzle-orm';
import { getDb, type DatabaseExecutor, type DatabaseTransaction } from '../../db/client.ts';
import { companies, managedMailInbox, managedMailReceipts, tickets } from '../../db/schema.ts';
import { inboundAddress, managedMailConfigured, readInboxPage, receiptIdPattern, type InboxMessage, type MailTransport } from './managed.ts';
import { InboundMessageError, ingestInboundInTransaction } from './service.ts';
import { ForbiddenError, NotFoundError } from '../validation.ts';

const ticketAlias = /^t-([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;
const addressPattern = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
const senderLoop = (sender: string) => sender.toLowerCase() === process.env.NEANDER_EMAIL_FROM?.trim().toLowerCase();

async function route(tx: DatabaseExecutor, base: string, recipients: string[]) {
  const [local, host] = base.split('@');
  const targets = new Map<string, string | null>();
  for (const recipient of new Set(recipients.map(address => address.toLowerCase()))) {
    const [name, domain] = recipient.split('@');
    if (domain !== host || !addressPattern.test(recipient) || (name !== local && !name.startsWith(local + '+'))) {
      throw new InboundMessageError('Message does not target this Neander mailbox');
    }
    const alias = name.slice(local.length + 1);
    const match = ticketAlias.exec(alias);
    if (match) {
      const ticketId = match.slice(1).join('-');
      const [ticket] = await tx.select({ companyId: tickets.companyId }).from(tickets)
        .innerJoin(companies, and(eq(companies.id, tickets.companyId), eq(companies.active, true)))
        .where(eq(tickets.id, ticketId));
      if (!ticket) throw new InboundMessageError('Unknown Neander IT Service Desk ticket alias');
      const earlier = targets.get(ticket.companyId);
      if (earlier && earlier !== ticketId) throw new InboundMessageError('Message targets multiple Neander IT Service Desk tickets');
      targets.set(ticket.companyId, ticketId);
    } else {
      const active = await tx.select({ id: companies.id }).from(companies)
        .where(and(eq(companies.active, true), alias ? eq(companies.slug, alias) : undefined)).limit(2);
      if (active.length !== 1) throw new InboundMessageError('Message does not identify one Neander IT Service Desk company');
      targets.set(active[0].id, targets.get(active[0].id) ?? null);
    }
  }
  if (targets.size !== 1) throw new InboundMessageError('Message does not identify one Neander IT Service Desk company');
  const [[companyId, ticketId]] = targets;
  return { companyId, ticketId };
}

function parseMessage(raw: Record<string, unknown>): InboxMessage {
  if (raw.sender_authenticated !== true || typeof raw.from !== 'string' || !addressPattern.test(raw.from) ||
      !Array.isArray(raw.to) || !raw.to.length || !raw.to.every(value => typeof value === 'string') ||
      typeof raw.message_id !== 'string' || !raw.message_id.trim() || raw.message_id.length > 2048 ||
      typeof raw.subject !== 'string' || typeof raw.text !== 'string' || !raw.text.trim() ||
      typeof raw.received_at !== 'string' || Number.isNaN(Date.parse(raw.received_at)) ||
      typeof raw.text_truncated !== 'boolean' || typeof raw.in_reply_to !== 'string' ||
      typeof raw.references !== 'string' || !raw.headers || typeof raw.headers !== 'object' ||
      Array.isArray(raw.headers) || !Object.values(raw.headers).every(value => typeof value === 'string')) {
    throw new InboundMessageError('Message lacks valid provider envelope or sender authentication');
  }
  return raw as InboxMessage;
}

type InboxOutcome = 'processed' | 'duplicate' | 'rejected' | 'suppressed';

async function processMessage(tx: DatabaseTransaction, raw: unknown, address: string): Promise<InboxOutcome> {
  const data = raw as Record<string, unknown> | null;
  if (typeof data?.receipt_id !== 'string' || !receiptIdPattern.test(data.receipt_id)) {
    throw new Error('Managed inbox returned an invalid receipt identifier');
  }
  const receiptId = data.receipt_id;
  const [created] = await tx.insert(managedMailReceipts).values({ receiptId, result: 'processing' })
    .onConflictDoNothing().returning({ receiptId: managedMailReceipts.receiptId });
  if (!created) return 'duplicate';

  let result: InboxOutcome;
  try {
    result = await tx.transaction(async (savepoint) => {
      const message = parseMessage(data);
      if (senderLoop(message.from)) return 'suppressed';
      const target = await route(savepoint, address, message.to);
      const ingestion = await ingestInboundInTransaction(savepoint, target.companyId, {
        messageId: message.message_id, sender: message.from, subject: message.subject,
        body: message.text, inReplyTo: message.in_reply_to, references: message.references,
        headers: message.headers, receivedAt: new Date(message.received_at),
        ticketAlias: target.ticketId, truncated: message.text_truncated,
      });
      if (ingestion.suppressed) return 'suppressed';
      return ingestion.duplicate ? 'duplicate' : 'processed';
    });
  } catch (error) {
    if (!(error instanceof InboundMessageError || error instanceof ForbiddenError || error instanceof NotFoundError)) throw error;
    result = 'rejected';
  }
  await tx.update(managedMailReceipts).set({ result }).where(eq(managedMailReceipts.receiptId, receiptId));
  return result;
}

export async function pollManagedInbox(transport: MailTransport = fetch) {
  const address = inboundAddress();
  const summary = { processed: 0, duplicate: 0, rejected: 0, suppressed: 0 };
  if (!address || !managedMailConfigured()) return summary;
  const db = getDb();
  const startedAt = Date.now();
  return db.transaction(async (lock) => {
    // Serialize sweeps for this published address. Page transactions advance the
    // cursor only after the corresponding ticket and receipt writes commit.
    const { rows } = await lock.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${address}, 0)) as acquired`);
    if (!rows[0]?.acquired) return summary;
    const [saved] = await db.select({ cursor: managedMailInbox.cursor }).from(managedMailInbox)
      .where(eq(managedMailInbox.address, address));
    let cursor = saved?.cursor ?? null;
    for (let pages = 0; pages < 3 && Date.now() - startedAt < 8_000; pages++) {
      const page = await readInboxPage(cursor, transport);
      if (page.cursor && cursor && page.cursor <= cursor) throw new Error('Managed inbox cursor did not advance');
      await db.transaction(async (tx) => {
        for (const message of page.messages) summary[await processMessage(tx, message, address)]++;
        await tx.insert(managedMailInbox).values({ address, cursor: page.cursor })
          .onConflictDoUpdate({ target: managedMailInbox.address, set: { cursor: page.cursor } });
      });
      cursor = page.cursor;
      if (cursor === null) break;
    }
    return summary;
  });
}
