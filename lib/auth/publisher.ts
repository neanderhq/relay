import { createRequire } from 'node:module';
import { IdentityUnavailable, managedIdentity } from './managed-identity.ts';

const requireRuntime = createRequire('/run/secrets/package.json');

export class PublisherSetupError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function firstPublisherEmail() {
  const address = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  if (!address) {
    const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    if (!helper) throw new PublisherSetupError(503, 'Publish or open a managed Preview in Neander before setting up Neander IT Service Desk.');
    let email: string | null;
    try {
      const { requestPreviewOwner } = requireRuntime(helper) as { requestPreviewOwner: () => Promise<string | null> };
      email = await requestPreviewOwner();
    } catch { throw new IdentityUnavailable(); }
    if (!email) throw new PublisherSetupError(403, 'Only the project owner can set up Neander IT Service Desk in Preview.');
    return email;
  }
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  const url = URL.parse(address);
  const local = mode === undefined && url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    && Boolean(managedIdentity()?.emulator) && process.env.NEANDER_AUTH_PROJECT_ID?.startsWith('demo-');
  if (!url || (!local && url.protocol !== 'https:') || url.pathname !== '/cloud/auth/first-publisher'
    || url.username || url.password || url.search || url.hash) throw new IdentityUnavailable();
  let response: Response;
  try {
    if (mode === 'app-pass') {
      const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? '');
      if (url.protocol !== 'https:' || runtime?.href !== `${url.origin}/`) {
        throw new IdentityUnavailable();
      }
      const { requestFirstPublisher } = requireRuntime('./publisher.cjs') as {
        requestFirstPublisher: () => Promise<Response>;
      };
      response = await requestFirstPublisher();
    } else if (local) {
      response = await fetch(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } else {
      throw new IdentityUnavailable();
    }
  } catch { throw new IdentityUnavailable(); }
  if (response.status === 409) throw new PublisherSetupError(409, 'The original publisher needs to verify their account in Neander.');
  if (!response.ok) throw new IdentityUnavailable();
  const result: unknown = await response.json().catch(() => { throw new IdentityUnavailable(); });
  if (typeof result !== 'object' || result === null || !('email' in result)
    || typeof result.email !== 'string' || !result.email.trim()) throw new IdentityUnavailable();
  return result.email;
}

type Identity = NonNullable<ReturnType<typeof managedIdentity>>;

async function identityRequest(identity: Identity, action: string, body: Record<string, unknown>) {
  let response: Response;
  try {
    response = await fetch(`${identity.endpoint}/v1/accounts:${action}?key=${encodeURIComponent(identity.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, tenantId: identity.tenantId }),
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
  } catch { throw new IdentityUnavailable(); }
  if (response.status >= 500) throw new IdentityUnavailable();
  return response;
}

export async function requestPublisherLink(email: string, origin: string) {
  if (email !== await firstPublisherEmail()) return;
  const identity = managedIdentity();
  if (!identity) throw new IdentityUnavailable();
  const response = await identityRequest(identity, 'sendOobCode', {
    email, requestType: 'EMAIL_SIGNIN', continueUrl: new URL('/setup', origin).href, canHandleCodeInApp: true,
  });
  if (!response.ok) throw new IdentityUnavailable();
}

export async function verifyPublisherClaim(email: string, code: string) {
  if (email !== await firstPublisherEmail()) throw new PublisherSetupError(403, 'Use the email address you published with in Neander.');
  const identity = managedIdentity();
  if (!identity) throw new IdentityUnavailable();
  const signedIn = await identityRequest(identity, 'signInWithEmailLink', { email, oobCode: code });
  if (!signedIn.ok) throw new PublisherSetupError(401, 'The sign-in link is invalid or expired. Request a new link.');
  const { idToken } = await signedIn.json();
  if (typeof idToken !== 'string') throw new IdentityUnavailable();
  const claim = await identity.tenant.verifyIdToken(idToken, true);
  if (claim.email?.toLowerCase() !== email || !claim.email_verified || claim.firebase.tenant !== identity.tenantId) {
    throw new PublisherSetupError(403, 'Use the email address you published with in Neander.');
  }
  return { identity, idToken, managedIdentity: identity.realm + claim.uid };
}

export async function setPublisherPassword(publisher: Awaited<ReturnType<typeof verifyPublisherClaim>>, password: string) {
  const updated = await identityRequest(publisher.identity, 'update', { idToken: publisher.idToken, password, returnSecureToken: true });
  if (!updated.ok) throw new PublisherSetupError(401, 'Request a new sign-in link to finish setting up Neander IT Service Desk.');
}
