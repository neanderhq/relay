import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { DatabaseExecutor } from '../../db/client.ts';
import { deliveryJobs } from '../../db/schema.ts';
import { RELAY_EMAIL_V2 } from './email.ts';

export const publicRecoveryJobPrefix = 'password-reset:';
export const recoveryTokenHours = 2;
export const deliveryJobDoneAt = new Date('9999-12-31T00:00:00Z');
export const managedRequestRejectedDetail = 'Managed email rejected the request format';

function key() {
  const secret = process.env.RELAY_QUEUE_SECRET;
  if (!secret || secret.length < 32) throw new Error('Configure a stable RELAY_QUEUE_SECRET of at least 32 characters before queuing private links');
  return createHash('sha256').update(secret).digest();
}
// Adapted from Accord seal/queueMail; never store invitation bearer tokens in plaintext.
export function seal(payload: unknown) {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const content = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64');
}
export function unseal(payload: string): unknown {
  if (!payload.startsWith('v1.')) throw new Error('Unsupported queue format');
  const bytes = Buffer.from(payload.slice(3), 'base64'); const cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
}
export async function queueMail(tx: DatabaseExecutor, companyId: string, kind: string, eventKey: string, payload: Record<string, unknown>) {
  // Persist the format before the first attempt so a retry can reproduce its request.
  return tx.insert(deliveryJobs).values({ companyId, kind, eventKey, payload: seal({ ...payload, emailFormat: RELAY_EMAIL_V2 }) }).onConflictDoNothing({ target: [deliveryJobs.companyId, deliveryJobs.eventKey] }).returning({ id: deliveryJobs.id });
}
export function publicOrigin() {
  const url = new URL(process.env.RELAY_PUBLIC_URL ?? 'http://localhost:3000');
  if (!['http:', 'https:'].includes(url.protocol) || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) throw new Error('Configure an HTTPS RELAY_PUBLIC_URL');
  return url.origin;
}
