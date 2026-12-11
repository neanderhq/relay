import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { sql } from 'drizzle-orm';
import type { getDb } from '../../db/client.ts';
import { assertPassword, hashPassword, verifyPassword } from './crypto.ts';
import { importTenantPasswordUser, TenantPasswordEnrollmentError } from './tenant-password-enrollment.ts';

export class IdentityUnavailable extends Error {
  constructor() { super('Relay sign-in is temporarily unavailable. Try again shortly.'); }
}
export class IdentityThrottled extends Error {
  constructor() { super('Too many sign-in attempts. Try again shortly.'); }
}
export class IdentityMismatch extends Error {
  constructor() { super('This sign-in could not be linked safely. Contact your administrator.'); }
}

export function identityErrorResponse(error: unknown) {
  if (error instanceof IdentityUnavailable) return Response.json({ error: error.message }, { status: 503 });
  if (error instanceof IdentityMismatch) return Response.json({ error: error.message }, { status: 409 });
  if (error instanceof IdentityThrottled) return Response.json({ error: error.message }, { status: 429 });
  return null;
}

function fixtureOrigin() {
  try {
    const host = new URL(process.env.RELAY_PUBLIC_URL ?? '').hostname;
    return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test');
  } catch { return false; }
}

export function managedIdentity() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const providers = process.env.NEANDER_AUTH_PROVIDERS;
  if (!projectId && !tenantId && !apiKey && !providers && !process.env.NEANDER_AUTH_DOMAIN && !emulator &&
      fixtureOrigin() && (process.env.NODE_ENV !== 'production' || process.env.RELAY_LOCAL_IDENTITY_FIXTURE === '1')) return null;
  if (!projectId || !tenantId || !apiKey || !providers?.split(',').includes('password')) throw new IdentityUnavailable();
  if (emulator && (!fixtureOrigin() || !/^(127\.0\.0\.1|localhost|host\.docker\.internal):\d{1,5}$/.test(emulator))) throw new IdentityUnavailable();

  // An app's ADC identity can belong to a different Google project.
  const name = 'relay-identity:' + projectId;
  const app = getApps().find((instance) => instance.name === name) ??
    initializeApp({ projectId, credential: applicationDefault() }, name);
  return {
    tenant: getAuth(app).tenantManager().authForTenant(tenantId),
    realm: projectId + '/' + tenantId + '/',
    projectId, tenantId, apiKey, emulator,
    endpoint: emulator ? 'http://' + emulator + '/identitytoolkit.googleapis.com' : 'https://identitytoolkit.googleapis.com',
  };
}

type Runtime = ReturnType<typeof managedIdentity>;
type Account = { email: string; name: string; managedIdentity: string | null };
type Credential = Account & { passwordHash: string };
type PasswordValues = { passwordHash: string; managedIdentity: string | null };
type Authentication = { credentials: PasswordValues; providerAuthenticatedAt: Date | null };

export function lockIdentity(db: Pick<ReturnType<typeof getDb>, 'execute'>, email: string) {
  return db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('relay-managed-identity'), hashtext(${email}))`);
}

function expectedUid(identity: NonNullable<Runtime>, account: Account) {
  if (account.managedIdentity) {
    if (!account.managedIdentity.startsWith(identity.realm)) throw new IdentityMismatch();
    return account.managedIdentity.slice(identity.realm.length);
  }
  // Stable across a lost create reply and a rolled-back local transaction.
  const secret = process.env.RELAY_QUEUE_SECRET;
  if (!secret || secret.length < 32) throw new IdentityUnavailable();
  return 'relay-' + createHmac('sha256', secret).update('relay:identity:' + account.email).digest('hex');
}

function providerCode(error: unknown) { return (error as { code?: string } | null)?.code; }

async function findNativeUser(identity: NonNullable<Runtime>, email: string) {
  try { return await identity.tenant.getUserByEmail(email); }
  catch (error) {
    if (providerCode(error) === 'auth/user-not-found') return null;
    throw new IdentityUnavailable();
  }
}

async function nativePasswordAuthTime(
  identity: NonNullable<Runtime>, email: string, password: string, uid: string, retrySameSecond = true,
): Promise<Date | null> {
  if (!password || password.length > 200) return null;
  let response: Response;
  let payload: { idToken?: unknown; error?: { message?: string } };
  try {
    response = await fetch(identity.endpoint + '/v1/accounts:signInWithPassword?key=' + encodeURIComponent(identity.apiKey), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ tenantId: identity.tenantId, email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(8000),
    });
    payload = await response.json();
  } catch { throw new IdentityUnavailable(); }
  if (!response.ok) {
    const reason = String(payload.error?.message ?? '').split(' : ')[0];
    if (['EMAIL_NOT_FOUND', 'INVALID_PASSWORD', 'INVALID_LOGIN_CREDENTIALS', 'USER_DISABLED'].includes(reason)) return null;
    if (reason === 'TOO_MANY_ATTEMPTS_TRY_LATER') throw new IdentityThrottled();
    throw new IdentityUnavailable();
  }
  if (typeof payload.idToken !== 'string') throw new IdentityUnavailable();
  try {
    const claim = await identity.tenant.verifyIdToken(payload.idToken, true);
    if (claim.uid !== uid || claim.email?.toLowerCase() !== email || claim.firebase.tenant !== identity.tenantId) return null;
    if (!Number.isSafeInteger(claim.auth_time) || claim.auth_time <= 0) return null;
    const authenticatedAt = claim.auth_time * 1000;
    if (retrySameSecond) {
      const user = await identity.tenant.getUser(uid);
      const wait = authenticatedAt + 1000 - Date.now();
      if (Date.parse(user.tokensValidAfterTime ?? '') === authenticatedAt && wait <= 1000) {
        // Past the cutoff second, ask for fresh proof without repeating the password change.
        if (wait > 0) await delay(wait);
        const refreshed = await nativePasswordAuthTime(identity, email, password, uid, false);
        if (refreshed) return refreshed;
      }
    }
    return new Date(authenticatedAt);
  } catch (error) {
    if (['auth/id-token-revoked', 'auth/user-disabled', 'auth/mismatching-tenant-id'].includes(providerCode(error) ?? '')) return null;
    throw new IdentityUnavailable();
  }
}

async function createNativeUser(identity: NonNullable<Runtime>, account: Account, uid: string, password: string): Promise<{uid: string; disabled?: boolean}> {
  const user = { uid, email: account.email, password, displayName: account.name };
  try {
    if (identity.emulator) return await identity.tenant.createUser(user);
    await importTenantPasswordUser(identity, user, async () => (await applicationDefault().getAccessToken()).access_token);
    return { uid };
  } catch (error) {
    const duplicate = ['auth/email-already-exists', 'auth/uid-already-exists'].includes(providerCode(error) ?? '');
    if (error instanceof TenantPasswordEnrollmentError || duplicate) {
      const existing = await findNativeUser(identity, account.email);
      if (existing?.uid === uid) return existing;
      if (existing || duplicate) throw new IdentityMismatch();
    }
    throw new IdentityUnavailable();
  }
}

function linkedValues(identity: NonNullable<Runtime>, uid: string): PasswordValues {
  return { managedIdentity: identity.realm + uid, passwordHash: 'managed' };
}

export async function initializePassword(identity: Runtime, account: Account, password: string): Promise<Authentication> {
  assertPassword(password);
  if (!identity) return { credentials: { managedIdentity: null, passwordHash: await hashPassword(password) }, providerAuthenticatedAt: null };
  const uid = expectedUid(identity, account);
  const user = await findNativeUser(identity, account.email) ?? await createNativeUser(identity, account, uid, password);
  if (user.uid !== uid || user.disabled) throw new IdentityMismatch();
  const providerAuthenticatedAt = await nativePasswordAuthTime(identity, account.email, password, uid);
  if (!providerAuthenticatedAt) throw new IdentityMismatch();
  return { credentials: linkedValues(identity, uid), providerAuthenticatedAt };
}

export async function authenticatePassword(identity: Runtime, account: Credential, password: string): Promise<Authentication | null> {
  const existing = { managedIdentity: account.managedIdentity, passwordHash: account.passwordHash };
  if (account.managedIdentity) {
    if (!identity) throw new IdentityUnavailable();
    const providerAuthenticatedAt = await nativePasswordAuthTime(identity, account.email, password, expectedUid(identity, account));
    return providerAuthenticatedAt ? { credentials: existing, providerAuthenticatedAt } : null;
  }
  if (!(await verifyPassword(password, account.passwordHash))) return null;
  // The previous hash authorizes one-time enrollment. It never issues a managed session.
  return identity ? initializePassword(identity, account, password) : { credentials: existing, providerAuthenticatedAt: null };
}

export async function replacePassword(identity: Runtime, account: Account, password: string): Promise<PasswordValues> {
  if (!identity) {
    if (account.managedIdentity) throw new IdentityUnavailable();
    return { managedIdentity: null, passwordHash: await hashPassword(password) };
  }
  const uid = expectedUid(identity, account);
  const current = await findNativeUser(identity, account.email);
  if (!current && !account.managedIdentity) return (await initializePassword(identity, account, password)).credentials;
  if (!current || current.uid !== uid || current.disabled) throw new IdentityMismatch();
  try {
    await identity.tenant.updateUser(uid, { password });
    await identity.tenant.revokeRefreshTokens(uid);
  } catch { throw new IdentityUnavailable(); }
  return linkedValues(identity, uid);
}

export async function linkedSessionIsCurrent(account: Account, createdAt: Date, providerAuthenticatedAt: Date | null, localCredential = false, legacyManagedSession = false) {
  if (!account.managedIdentity) return true;
  const identity = managedIdentity();
  if (!identity) return false;
  let user: UserRecord;
  try { user = await identity.tenant.getUser(expectedUid(identity, account)); }
  catch (error) {
    if (error instanceof IdentityMismatch || providerCode(error) === 'auth/user-not-found') return false;
    throw new IdentityUnavailable();
  }
  if (user.disabled || user.email?.toLowerCase() !== account.email) return false;
  const revokedAfter = user.tokensValidAfterTime == null ? 0 : Date.parse(user.tokensValidAfterTime);
  if (!Number.isFinite(revokedAfter)) return false;
  // Provider authentication and revocation share a seconds-resolution clock.
  if (providerAuthenticatedAt) return revokedAfter < providerAuthenticatedAt.getTime();
  const nativeCreated = Date.parse(user.metadata.creationTime ?? '');
  if (!Number.isFinite(nativeCreated) || nativeCreated <= 0) return false;
  if (localCredential || createdAt.getTime() < nativeCreated) return revokedAfter < nativeCreated;
  // Migrated managed sessions have no provider authentication time. A revocation
  // in the creation second could be newer than the session, so require reauthentication.
  const enrollmentSecond = Math.floor(nativeCreated / 1000) * 1000;
  return legacyManagedSession && revokedAfter < enrollmentSecond;
}

export async function requireCurrentProviderAuthentication(account: Account, createdAt: Date, providerAuthenticatedAt: Date | null) {
  if (providerAuthenticatedAt && !await linkedSessionIsCurrent(account, createdAt, providerAuthenticatedAt)) {
    throw new IdentityUnavailable();
  }
}
