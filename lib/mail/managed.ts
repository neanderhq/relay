import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { Hash } from '@smithy/core/serde';
import { HttpRequest } from '@smithy/core/transport';
import { SignatureV4 } from '@smithy/signature-v4';

export type MailTransport = typeof fetch;

export type ManagedReceipt =
  | { status: 'queued' | 'expired' }
  | { status: 'accepted'; provider_message_id: string }
  | { status: 'rejected'; error_code: string }
  | { status: 'uncertain'; retry_at?: number };

export type InboxMessage = {
  receipt_id: string;
  from: string;
  to: string[];
  received_at: string;
  sender_authenticated: boolean;
  subject: string;
  text: string;
  text_truncated: boolean;
  message_id: string;
  in_reply_to: string;
  references: string;
  headers: Record<string, string>;
};

export class MailApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Managed email API returned ${status}`);
    this.status = status;
  }
}

const credentials = defaultProvider();
const sha256 = Hash.bind(null, 'sha256');
export const managedMailConfigured = () => Boolean(process.env.NEANDER_EMAIL_API_URL && process.env.AWS_REGION);
export const receiptIdPattern = /^[a-z0-9]{16,128}$/;

export function inboundAddress() {
  const configured = process.env.NEANDER_EMAIL_INBOUND_ADDRESS?.trim().toLowerCase();
  if (!configured) return undefined;
  if (!/^[a-z0-9][a-z0-9._-]*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(configured)) {
    throw new Error('Invalid Neander inbox address');
  }
  return configured;
}

export function ticketReplyAddress(ticketId: string) {
  const address = inboundAddress();
  if (!address) return undefined;
  const [local, host] = address.split('@');
  return `${local}+t-${ticketId.replaceAll('-', '').toLowerCase()}@${host}`;
}

async function call(path: string, transport: MailTransport, options?: { key: string; body: string }) {
  const region = process.env.AWS_REGION;
  if (!region || !process.env.NEANDER_EMAIL_API_URL) throw new Error('Managed email is not configured');
  const base = new URL(process.env.NEANDER_EMAIL_API_URL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Invalid managed email endpoint');
  const url = new URL(base.href.replace(/\/+$/, '') + path);
  const signer = new SignatureV4({ credentials, region, service: 'execute-api', sha256 });
  const request = await signer.sign(new HttpRequest({
    protocol: url.protocol, hostname: url.hostname, port: url.port ? Number(url.port) : undefined,
    method: options ? 'POST' : 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams),
    headers: { host: url.host, ...(options ? { 'content-type': 'application/json', 'idempotency-key': options.key } : {}) },
    body: options?.body,
  }));
  const response = await transport(url.href, {
    method: request.method, headers: request.headers, body: options?.body,
    signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store',
  });
  if (!response.ok) throw new MailApiError(response.status);
  return response;
}

export async function readSendReceipt(key: string, body: string | undefined, transport: MailTransport): Promise<ManagedReceipt> {
  const response = body === undefined ? await call(`/v1/send/${key}`, transport) : await call('/v1/send', transport, { key, body });
  const value = await response.json();
  if (value?.status === 'queued' || value?.status === 'expired') return { status: value.status };
  if (value?.status === 'accepted' && typeof value.provider_message_id === 'string' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(value.provider_message_id)) {
    return { status: value.status, provider_message_id: value.provider_message_id };
  }
  if (value?.status === 'rejected' && typeof value.error_code === 'string' && /^\w{1,100}$/.test(value.error_code)) {
    return { status: value.status, error_code: value.error_code };
  }
  if (value?.status === 'uncertain') {
    const retryAt = value.retry_at;
    if (retryAt === undefined || (Number.isSafeInteger(retryAt) && retryAt > 0 && retryAt <= 8_640_000_000_000)) {
      return { status: value.status, ...(retryAt !== undefined ? { retry_at: retryAt } : {}) };
    }
  }
  throw new Error('Managed email returned an invalid send receipt');
}

export async function readInboxPage(cursor: string | null, transport: MailTransport) {
  const response = await call(`/v1/inbox${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, transport);
  const value = await response.json();
  if (!Array.isArray(value?.messages) ||
      !(value.cursor === null || (typeof value.cursor === 'string' && receiptIdPattern.test(value.cursor)))) {
    throw new Error('Managed email returned an invalid inbox page');
  }
  return { messages: value.messages as unknown[], cursor: value.cursor as string | null };
}
