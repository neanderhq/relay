import { randomUUID } from 'node:crypto';
import { and, eq, gt, gte, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { catalogApprovals, catalogRequests, changes, companies, deliveryAttempts, deliveryJobs, memberships, recoveryTokens, users } from '../../db/schema.ts';
import { MailApiError, managedMailConfigured, readSendReceipt, ticketReplyAddress, type MailTransport } from '../mail/managed.ts';
import { escapeEmailHtml as escapeHtml, RELAY_EMAIL_V2, renderFormattedEmail } from './email.ts';
import { deliveryJobDoneAt, hasOnlyRejectedSubmissions, managedRequestRejectedDetail, publicRecoveryJobPrefix, recoveryTokenHours, seal, unseal } from './queue.ts';

export type MailPayload = {
  toAddress?: string; email?: string; subject: string; body?: string; text?: string;
  messageId?: string; ticketId?: string; replyTo?: string; actionUrl?: string; actionLabel?: string;
  preview?: string; emailFormat?: number; recipientUserId?: string;
};
type Job = {
  id: string; kind: string; payload: string; attempts: number;
  managed_request: string | null; managed_receipt_seen: boolean; ticket_id: string | null;
  previous_status: string; has_delivery_evidence: boolean; event_key: string; created_at_ms: number;
};
type JobResult = {
  status: string; detail: string; nextAt?: Date; providerId?: string; receiptSeen?: boolean; noAttempt?: boolean;
};

const after = (milliseconds: number) => new Date(Date.now() + milliseconds);
const recoveryReceiptWindowMs = (recoveryTokenHours * 60 + 30) * 60_000;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
class RecoverySubmissionExpired extends Error {}
class MailRecipientIneligible extends Error {}
const staffMailHeld: JobResult = {
  status: 'held', detail: 'Staff mail recipient membership could not be verified', noAttempt: true,
};

async function canHoldUnsubmittedMail(job: Job) {
  if (!job.managed_request) return true;
  // A manually retried job is pending. A reclaimed processing job may have
  // sent its frozen request after the last recorded rejection.
  return job.previous_status === 'pending' && !job.has_delivery_evidence &&
    await hasOnlyRejectedSubmissions(getDb(), job.id, job.attempts, true);
}

async function approvalReceiptOnly(job: Job) {
  if (job.has_delivery_evidence || job.previous_status === 'uncertain') return true;
  if (job.previous_status !== 'processing' || !job.managed_request) return false;
  // A reclaimed lease may have interrupted an earlier receipt-only lookup.
  const [attempt] = await getDb().select({ id: deliveryAttempts.id }).from(deliveryAttempts)
    .where(and(eq(deliveryAttempts.jobId, job.id), eq(deliveryAttempts.status, 'uncertain'))).limit(1);
  return Boolean(attempt);
}

async function approvalRecipientEligible(job: Job, claim: string, body: BodyInit | null | undefined) {
  // Both producers already bind the approval record and recipient in the event key.
  // Use that binding for jobs queued before this check was added as well.
  const changeNotice = job.kind === 'change_approval';
  const parts = job.event_key.split(':');
  if (parts.length !== (changeNotice ? 4 : 5) || parts[0] !== (changeNotice ? 'change-approval' : 'approval')) return false;
  const recordId = parts[1];
  const stage = changeNotice ? undefined : parts[2];
  const revisionPart = parts.at(-2)!;
  const revision = Number(revisionPart);
  const recipientId = parts.at(-1)!;
  if (!uuidPattern.test(recordId) || !uuidPattern.test(recipientId) ||
      !/^[1-9]\d*$/.test(revisionPart) || revision > 2_147_483_647 ||
      typeof body !== 'string') return false;

  // Authorize the actual address in the signed request, including frozen retries.
  let address: string;
  try {
    const to = JSON.parse(body)?.to;
    if (!Array.isArray(to) || to.length !== 1 || typeof to[0] !== 'string') return false;
    address = to[0];
  } catch { return false; }

  const db = getDb();
  const recipient = db.select({ id: users.id }).from(deliveryJobs)
    .innerJoin(companies, and(eq(companies.id, deliveryJobs.companyId), eq(companies.active, true)))
    .innerJoin(memberships, and(eq(memberships.companyId, deliveryJobs.companyId), eq(memberships.userId, recipientId), eq(memberships.active, true)))
    .innerJoin(users, and(eq(users.id, memberships.userId), eq(users.email, address), eq(users.active, true)));
  const owned = and(eq(deliveryJobs.id, job.id), eq(deliveryJobs.managedClaim, claim));
  if (changeNotice) {
    const [eligible] = await recipient
      .innerJoin(changes, and(eq(changes.companyId, deliveryJobs.companyId), eq(changes.id, recordId)))
      .where(and(owned, eq(changes.status, 'pending_approval'),
        eq(sql`coalesce(${changes.approvalVersion}, ${changes.version})`, revision),
        ne(changes.requesterId, recipientId), or(isNull(changes.ownerId), ne(changes.ownerId, recipientId)),
        or(eq(memberships.role, 'admin'), and(eq(memberships.role, 'it_manager'), ne(changes.type, 'emergency')))));
    return Boolean(eligible);
  }

  if (stage !== 'manager' && stage !== 'service_owner') return false;
  // Reassigning the other stage advances the request revision without changing this assignment.
  const [eligible] = await recipient
    .innerJoin(catalogRequests, and(eq(catalogRequests.companyId, deliveryJobs.companyId), eq(catalogRequests.id, recordId)))
    .innerJoin(catalogApprovals, and(eq(catalogApprovals.companyId, deliveryJobs.companyId), eq(catalogApprovals.requestId, catalogRequests.id)))
    .where(and(owned, eq(catalogRequests.status, 'pending_approval'), gte(catalogRequests.revision, revision),
      ne(catalogRequests.requesterId, recipientId), eq(catalogApprovals.stage, stage),
      eq(catalogApprovals.decision, 'pending'), eq(catalogApprovals.approverId, recipientId),
      notExists(db.select({ id: catalogApprovals.id }).from(catalogApprovals)
        .where(and(eq(catalogApprovals.companyId, deliveryJobs.companyId), eq(catalogApprovals.requestId, catalogRequests.id),
          ne(catalogApprovals.stage, stage), eq(catalogApprovals.decisionBy, recipientId))))));
  return Boolean(eligible);
}

export function renderEmail(subject: string, text: string, actionUrl?: string, actionLabel?: string) {
  const safe = escapeHtml(text).replaceAll('\n', '<br>');
  let action = '';
  if (actionUrl && actionLabel) {
    try {
      const url = new URL(actionUrl);
      if (['http:', 'https:'].includes(url.protocol)) {
        action = `<p><a href="${escapeHtml(url.toString())}" style="display:inline-block;padding:12px 18px;background:#1f4d5a;color:#fff;text-decoration:none;border-radius:4px">${escapeHtml(actionLabel)}</a></p>`;
      }
    } catch { /* Preserve the original renderer's handling of malformed stored actions. */ }
  }
  const textAction = action ? `\n\n${actionLabel}: ${actionUrl}` : '';
  return {
    text: `Neander IT Service Desk\n\n${subject}\n\n${text}${textAction}`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937"><p style="font-weight:bold">Neander IT Service Desk</p><h1>${escapeHtml(subject)}</h1><p>${safe}</p>${action}<small>Sent by Neander IT Service Desk.</small></body></html>`,
  };
}

export function prepareMail(payload: MailPayload, ticketId?: string | null):
  { request: string } | { status: 'failed' | 'qa_blocked'; detail: string } {
  const to = payload?.toAddress ?? payload?.email;
  const body = payload?.body ?? payload?.text;
  if (typeof to !== 'string' || !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(to) ||
      typeof body !== 'string' || !body.trim() || typeof payload.subject !== 'string' ||
      !payload.subject.trim() || payload.subject.length > 998 || /[\r\n]/.test(payload.subject)) {
    return { status: 'failed', detail: 'Mail payload is incomplete' };
  }
  if (/\.test$/i.test(to)) return { status: 'qa_blocked', detail: 'Recipient uses a reserved .test domain' };
  const rendered = payload.emailFormat === RELAY_EMAIL_V2
    ? renderFormattedEmail({ subject: payload.subject, body, preview: payload.preview, actionUrl: payload.actionUrl, actionLabel: payload.actionLabel })
    : renderEmail(payload.subject, body, payload.actionUrl, payload.actionLabel);
  const thread = ticketId ?? payload.ticketId;
  const replyTo = payload.replyTo && thread ? ticketReplyAddress(thread) : undefined;
  return { request: JSON.stringify({ to: [to], subject: payload.subject, ...rendered, ...(replyTo ? { reply_to: replyTo } : {}) }) };
}

async function reconcile(job: Job, claim: string, transport: MailTransport, lookupOnly = false): Promise<JobResult> {
  if (job.kind.startsWith('asset.') && !job.payload.startsWith('v1.')) {
    return { status: 'not_configured', detail: 'Asset reminder event has no notification recipient', noAttempt: true };
  }
  let request: string | undefined;
  let send = transport;
  const approvalNotice = job.kind === 'approval' || job.kind === 'change_approval';
  const receiptOnly = lookupOnly || job.managed_receipt_seen || Boolean(job.managed_request && job.attempts >= 5) ||
    (approvalNotice && await approvalReceiptOnly(job));
  if (!receiptOnly) {
    let payload: MailPayload | undefined;
    if (!job.managed_request || job.kind === 'ticket_reply') {
      try {
        const stored = unseal(job.payload);
        if (!stored || typeof stored !== 'object') throw new Error('Invalid mail payload');
        payload = stored as MailPayload;
      } catch {
        if (job.managed_request) return reconcile(job, claim, transport, true);
        return { status: 'failed', detail: 'Unable to decrypt or validate mail payload', noAttempt: true };
      }
    }
    if (approvalNotice) {
      send = async (url, init) => {
        // The signer has finished. Check current eligibility immediately before a submission.
        if (!await approvalRecipientEligible(job, claim, init?.body)) throw new MailRecipientIneligible();
        return transport(url, init);
      };
    } else if (job.kind === 'ticket_reply' && payload?.toAddress !== undefined) {
      // Staff-composed mail uses toAddress, including jobs queued before recipient IDs were stored.
      const { recipientUserId, toAddress } = payload;
      if (typeof recipientUserId !== 'string' || typeof toAddress !== 'string') {
        return await canHoldUnsubmittedMail(job) ? staffMailHeld : reconcile(job, claim, transport, true);
      }
      send = async (url, init) => {
        // Check after signing, immediately before handing the request to the transport.
        const [recipient] = await getDb().select({ id: users.id }).from(users)
          .innerJoin(memberships, eq(memberships.userId, users.id))
          .innerJoin(deliveryJobs, eq(deliveryJobs.companyId, memberships.companyId))
          .where(and(eq(users.id, recipientUserId), eq(users.email, toAddress), eq(users.active, true),
            eq(memberships.active, true), eq(deliveryJobs.id, job.id), eq(deliveryJobs.managedClaim, claim)));
        if (!recipient) throw new MailRecipientIneligible();
        return transport(url, init);
      };
    }
    if (job.managed_request) {
      try {
        const stored = unseal(job.managed_request);
        if (typeof stored !== 'string') throw new Error('Invalid stored request');
        request = stored;
      } catch {
        return { status: 'uncertain', detail: 'Frozen managed request is unavailable; review required', noAttempt: true };
      }
    } else {
      let formatted: ReturnType<typeof prepareMail>;
      try { formatted = prepareMail(payload!, job.ticket_id); }
      catch { return { status: 'failed', detail: 'Unable to decrypt or validate mail payload', noAttempt: true }; }
      if (!('request' in formatted)) return { status: formatted.status, detail: formatted.detail, noAttempt: true };
      if (!managedMailConfigured()) {
        return { status: 'not_configured', detail: 'Neander managed email is unavailable', noAttempt: true };
      }
      request = formatted.request;
      const [owned] = await getDb().update(deliveryJobs).set({ managedRequest: seal(request) })
        .where(and(eq(deliveryJobs.id, job.id), eq(deliveryJobs.managedClaim, claim))).returning({ id: deliveryJobs.id });
      if (!owned) return { status: 'retry', detail: 'Email claim changed', noAttempt: true };
    }
  }

  try {
    const receipt = await readSendReceipt(job.id, request, send);
    switch (receipt.status) {
      case 'queued':
        return { status: 'queued', detail: 'Neander saved the send job', receiptSeen: true, nextAt: after(60_000) };
      case 'accepted':
        return { status: 'accepted', detail: 'Accepted by SES', receiptSeen: true, providerId: receipt.provider_message_id };
      case 'rejected':
        return { status: 'rejected', detail: receipt.error_code, receiptSeen: true };
      case 'expired':
        return { status: 'expired', detail: 'Initial SES submission expired', receiptSeen: true };
      case 'uncertain':
        return { status: 'uncertain', detail: receipt.retry_at ? 'SES acceptance is unresolved; Neander may submit again' : 'SES acceptance is unresolved',
          receiptSeen: true, nextAt: receipt.retry_at ? after(60_000) : after(15 * 60_000) };
    }
  } catch (error) {
    if (error instanceof MailRecipientIneligible) {
      if (!await canHoldUnsubmittedMail(job)) return reconcile(job, claim, transport, true);
      return approvalNotice
        ? { status: 'held', detail: 'Approval mail recipient eligibility could not be verified', noAttempt: true }
        : staffMailHeld;
    }
    if (error instanceof RecoverySubmissionExpired) {
      return { status: 'uncertain', detail: 'Reset link is no longer usable; checking for an existing receipt',
        nextAt: after(60_000), noAttempt: true };
    }
    if (error instanceof MailApiError && error.status === 409) {
      return { status: 'uncertain', detail: 'Managed send key conflicted with the frozen request; review required' };
    }
    if (receiptOnly) {
      return { status: 'uncertain', detail: 'Saved managed receipt could not be read; checking again', nextAt: after(60_000) };
    }
    if (error instanceof MailApiError && [400, 413, 422].includes(error.status)) {
      return { status: 'failed', detail: managedRequestRejectedDetail };
    }
    if (job.attempts >= 4) {
      return { status: 'uncertain', detail: 'Managed queue acknowledgement remains unavailable; checking the same key without submitting again', nextAt: after(60_000) };
    }
    return { status: 'retry', detail: 'Managed queue acknowledgement unavailable; retrying the same key and request',
      nextAt: after(60_000 * 2 ** (job.attempts + 1)) };
  }
}

async function reconcileRecovery(job: Job, claim: string, transport: MailTransport): Promise<JobResult> {
  const deadline = job.created_at_ms + recoveryReceiptWindowMs;
  const hasReceiptHistory = Boolean(job.managed_request || job.managed_receipt_seen);
  if (Date.now() >= deadline && hasReceiptHistory) {
    return { status: 'uncertain', detail: 'Reset delivery receipt window ended; review required', noAttempt: true };
  }

  const recoveryId = job.event_key.slice(publicRecoveryJobPrefix.length);
  const canSubmit = async () => {
    if (Date.now() >= deadline || !uuidPattern.test(recoveryId)) return false;
    const [grant] = await getDb().select({ id: recoveryTokens.id }).from(recoveryTokens).where(and(
      eq(recoveryTokens.id, recoveryId), isNull(recoveryTokens.usedAt),
      gt(recoveryTokens.expiresAt, sql`statement_timestamp()`),
    ));
    return Boolean(grant);
  };
  const lookupOnly = job.managed_receipt_seen || (hasReceiptHistory && job.attempts >= 5) || !await canSubmit();
  if (lookupOnly && !hasReceiptHistory) {
    return { status: 'expired', detail: 'Reset link is no longer usable', noAttempt: true };
  }

  const result = await reconcile(job, claim, async (url, init) => {
    // The grant may have been used or superseded while preparing and signing the send.
    if (init?.method === 'POST' && !await canSubmit()) throw new RecoverySubmissionExpired();
    return transport(url, init);
  }, lookupOnly);
  if (result.nextAt && result.nextAt.getTime() > deadline) result.nextAt = new Date(deadline);
  return result;
}

export async function runJobs(transport: MailTransport = fetch, companyId?: string) {
  const db = getDb();
  const counts = { processed: 0, accepted: 0 };
  const companyFilter = companyId ? sql`AND company_id = ${companyId}` : sql``;
  const startedAt = Date.now();
  // Leave time for the authenticated scheduler callback to return. Older due jobs
  // continue on the next tick. A lost claim can only repeat the frozen request.
  for (let count = 0; count < 50 && Date.now() - startedAt < 12_000; count++) {
    const claim = randomUUID();
    const claimed = await db.execute(sql`WITH due AS (
      SELECT id, status FROM delivery_jobs WHERE next_at<=now() ${companyFilter}
        AND (status='pending' OR (managed_request IS NOT NULL AND status IN ('retry','queued','uncertain'))
             OR (status='processing' AND managed_claim IS NOT NULL))
        ORDER BY next_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE delivery_jobs AS job SET status='processing', managed_claim=${claim}, next_at=now()+interval '2 minutes'
      FROM due WHERE job.id=due.id
      RETURNING job.id, job.kind, job.payload, job.attempts, job.managed_request, job.managed_receipt_seen,
        job.ticket_id, job.event_key, due.status AS previous_status,
        (job.provider_id IS NOT NULL OR job.outbound_message_id IS NOT NULL) AS has_delivery_evidence,
        floor(extract(epoch FROM job.created_at) * 1000)::double precision AS created_at_ms`);
    const [job] = claimed.rows as unknown as Job[];
    if (!job) break;
    const result = job.kind === 'password_reset' && job.event_key.startsWith(publicRecoveryJobPrefix)
      ? await reconcileRecovery(job, claim, transport)
      : await reconcile(job, claim, transport);
    await db.transaction(async (tx) => {
      const [updated] = await tx.update(deliveryJobs).set({
        status: result.status, attempts: job.attempts + (result.noAttempt ? 0 : 1),
        managedClaim: null, ...(result.receiptSeen ? { managedReceiptSeen: true } : {}),
        lastError: ['accepted', 'queued'].includes(result.status) ? null : result.detail,
        providerId: result.providerId, nextAt: result.nextAt ?? deliveryJobDoneAt,
      }).where(and(eq(deliveryJobs.id, job.id), eq(deliveryJobs.managedClaim, claim))).returning({ id: deliveryJobs.id });
      if (!updated) return;
      await tx.insert(deliveryAttempts).values({ jobId: job.id, status: result.status, detail: result.detail });
      counts.processed++;
      if (result.status === 'accepted') counts.accepted++;
    });
  }
  return counts;
}

export async function listJobs(companyId: string) {
  const db = getDb();
  const rows = await db.select({ id: deliveryJobs.id, kind: deliveryJobs.kind, eventKey: deliveryJobs.eventKey,
    status: deliveryJobs.status, attempts: deliveryJobs.attempts, nextAt: deliveryJobs.nextAt,
    lastError: deliveryJobs.lastError, providerId: deliveryJobs.providerId, createdAt: deliveryJobs.createdAt
  }).from(deliveryJobs).where(eq(deliveryJobs.companyId, companyId));
  return Promise.all(rows.map(async (job) => ({ ...job, deliveryAttempts: await db.select({
    status: deliveryAttempts.status, detail: deliveryAttempts.detail, createdAt: deliveryAttempts.createdAt
  }).from(deliveryAttempts).where(eq(deliveryAttempts.jobId, job.id)) })));
}

export async function retryJob(companyId: string, id: string) {
  const [job] = await getDb().update(deliveryJobs).set({ status: 'pending', attempts: 0, nextAt: new Date(), lastError: null })
    .where(and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.id, id), sql`${deliveryJobs.status} IN ('failed','not_configured')`))
    .returning({ id: deliveryJobs.id });
  if (!job) throw new Error('Only failed or not-configured jobs may be retried');
  return job;
}
