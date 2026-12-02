import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { deliveryAttempts, deliveryJobs } from '../../db/schema.ts';
import { unseal } from './queue.ts';
import { escapeEmailHtml as escapeHtml, RELAY_EMAIL_V2, renderFormattedEmail } from './email.ts';

export type MailPayload = { toAddress?: string; email?: string; subject: string; body?: string; text?: string; messageId?: string; ticketId?: string; replyTo?: string; actionUrl?: string; actionLabel?: string; preview?: string; emailFormat?: number };
export type MailTransport = typeof fetch;
type ClaimedJob = { id: string; kind: string; payload: string; attempts: number; event_key: string };
export function renderEmail(subject:string, text:string, actionUrl?:string, actionLabel?:string) { const safe=escapeHtml(text).replaceAll('\n','<br>'); let action=''; if(actionUrl&&actionLabel){try{const url=new URL(actionUrl);if(['http:','https:'].includes(url.protocol))action=`<p><a href="${escapeHtml(url.toString())}" style="display:inline-block;padding:12px 18px;background:#1f4d5a;color:#fff;text-decoration:none;border-radius:4px">${escapeHtml(actionLabel)}</a></p>`;}catch{/* Ignore malformed action links. */}} const textAction=action?`\n\n${actionLabel}: ${actionUrl}`:''; return { text:`Relay\n\n${subject}\n\n${text}${textAction}`, html:`<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937"><p style="font-weight:bold">Relay</p><h1>${escapeHtml(subject)}</h1><p>${safe}</p>${action}<small>Sent by Relay.</small></body></html>` }; }

export function mailConfigured() {
  return process.env.EMAIL_DISPATCH_ENABLED === '1' && Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export async function providerSend(payload: MailPayload, eventKey: string, transport: MailTransport = fetch) {
  const toAddress=payload.toAddress??payload.email??''; const body=payload.body??payload.text??'';
  if (!toAddress.includes('@') || !payload.subject || !body) return { status: 'failed' as const, detail: 'Mail payload is incomplete' };
  if (/\.test$/i.test(toAddress.split('@').at(-1) ?? '')) return { status: 'qa_blocked', detail: 'Recipient uses a reserved .test domain' };
  if (!mailConfigured()) return { status: 'not_configured', detail: 'Email dispatch is disabled or provider settings are missing' };
  // Earlier jobs may already have submitted their original payload to Resend.
  const rendered = payload.emailFormat === RELAY_EMAIL_V2
    ? renderFormattedEmail({ ...payload, body })
    : renderEmail(payload.subject, body, payload.actionUrl, payload.actionLabel);
  try {
    const response = await transport('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': eventKey },
      body: JSON.stringify({ from: `Relay <${process.env.EMAIL_FROM}>`, to: [toAddress], ...(payload.replyTo ? { reply_to: [payload.replyTo] } : {}), subject: payload.subject, text: rendered.text, html: rendered.html, headers: { 'X-Relay-Loop': 'true', ...(payload.messageId ? { 'Message-ID': payload.messageId } : {}) } }),
    });
    const result = await response.json().catch(() => ({})) as { id?: string; message?: string };
    return response.ok ? { status: 'sent', detail: 'Accepted by Resend', providerId: result.id } : { status: 'retry' as const, detail: result.message ?? `Resend returned ${response.status}` };
  } catch (error) { return { status: 'retry' as const, detail: error instanceof Error ? error.message : 'Provider request failed' }; }
}

export async function runJobs(transport: MailTransport = fetch, companyId?: string) {
  const db = getDb(); let delivered = 0; let processed = 0;
  // A claim is committed before the network call; a stale processing job is never resent automatically.
  await db.update(deliveryJobs).set({ status: 'uncertain', lastError: 'Worker interrupted; reconcile with provider before any resend' }).where(and(eq(deliveryJobs.status, 'processing'), sql`${deliveryJobs.nextAt} < now()`, companyId ? eq(deliveryJobs.companyId, companyId) : undefined));
  for (;;) {
    const [job] = await db.transaction(async (tx) => {
      const companyFilter = companyId ? sql`AND company_id = ${companyId}` : sql``;
      const claimed = await tx.execute(sql`UPDATE delivery_jobs SET status='processing', next_at=now()+interval '10 minutes' WHERE id=(SELECT id FROM delivery_jobs WHERE status IN ('pending','retry') AND next_at<=now() AND attempts<5 ${companyFilter} ORDER BY next_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
      return claimed.rows as unknown as ClaimedJob[];
    });
    if (!job) break;
    processed++;
    try {
      if(job.kind.startsWith('asset.')&&!job.payload.startsWith('v1.')){
        await db.transaction(async(tx)=>{await tx.update(deliveryJobs).set({status:'not_configured',lastError:'Asset reminder event is recorded; no recipient notification is configured',nextAt:new Date('9999-12-31T00:00:00Z')}).where(eq(deliveryJobs.id,job.id));await tx.insert(deliveryAttempts).values({jobId:job.id,status:'not_configured',detail:'No asset alert recipient is configured'});});
        continue;
      }
      const payload = unseal(job.payload) as MailPayload;
      if (!payload || typeof (payload.toAddress??payload.email) !== 'string' || typeof payload.subject !== 'string' || typeof (payload.body??payload.text) !== 'string') throw new Error('Invalid mail job payload');
      const result = await providerSend(payload, job.event_key, transport); const attempts = job.attempts + (result.status === 'not_configured' || result.status === 'qa_blocked' ? 0 : 1);
      const status = result.status === 'retry' ? attempts >= 5 ? 'failed' : 'retry' : result.status;
      await db.transaction(async (tx) => {
        await tx.update(deliveryJobs).set({ status, attempts, lastError: status === 'sent' ? null : result.detail, providerId: 'providerId' in result ? result.providerId ?? null : null, nextAt: status === 'retry' ? new Date(Date.now() + Math.min(3_600_000, 60_000 * 2 ** attempts)) : new Date('9999-12-31T00:00:00Z') }).where(eq(deliveryJobs.id, job.id));
        await tx.insert(deliveryAttempts).values({ jobId: job.id, status, detail: result.detail });
      });
      if (status === 'sent') delivered++;
    } catch (error) {
      await db.transaction(async (tx) => {
        await tx.update(deliveryJobs).set({ status: 'failed', attempts: job.attempts + 1, lastError: error instanceof Error ? error.message : 'Unable to process mail job', nextAt: new Date('9999-12-31T00:00:00Z') }).where(eq(deliveryJobs.id, job.id));
        await tx.insert(deliveryAttempts).values({ jobId: job.id, status: 'failed', detail: 'Unable to decrypt or validate mail payload' });
      });
    }
  }
  return { processed, delivered };
}

export async function listJobs(companyId:string) {
  const db=getDb();const rows=await db.select({ id:deliveryJobs.id,kind:deliveryJobs.kind,eventKey:deliveryJobs.eventKey,status:deliveryJobs.status,attempts:deliveryJobs.attempts,nextAt:deliveryJobs.nextAt,lastError:deliveryJobs.lastError,providerId:deliveryJobs.providerId,createdAt:deliveryJobs.createdAt }).from(deliveryJobs).where(eq(deliveryJobs.companyId,companyId));return Promise.all(rows.map(async job=>({...job,deliveryAttempts:await db.select({status:deliveryAttempts.status,detail:deliveryAttempts.detail,createdAt:deliveryAttempts.createdAt}).from(deliveryAttempts).where(eq(deliveryAttempts.jobId,job.id))})));
}
export async function retryJob(companyId:string,id:string) {
  const [job]=await getDb().update(deliveryJobs).set({status:'pending',attempts:0,nextAt:new Date(),lastError:null}).where(and(eq(deliveryJobs.companyId,companyId),eq(deliveryJobs.id,id),sql`${deliveryJobs.status} IN ('failed','not_configured')`)).returning({id:deliveryJobs.id});
  if(!job)throw new Error('Only failed or not-configured jobs may be retried'); return job;
}
