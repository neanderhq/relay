import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDb } from '../../db/client.ts';
import { companies, invitations, memberships, peopleAudit, recoveryTokens, sessions, users } from '../../db/schema.ts';
import { assertPassword, newOpaqueToken, tokenDigest, verifyPassword } from './crypto.ts';
import { authenticatePassword, IdentityThrottled, initializePassword, linkedSessionIsCurrent, lockIdentity, managedIdentity, replacePassword, requireCurrentProviderAuthentication } from './managed-identity.ts';
import { safeUser, type Role } from './authorization.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';

const SESSION_DAYS = 14;
const TOKEN_HOURS = 2;
const expiry = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
const normalizedEmail = (email: string) => email.trim().toLowerCase();
// Leave room in the database pool for other requests, even during legacy enrollment.
const MAX_SIGN_IN_TRANSACTIONS = 4;
const candidateReads = {
  active: new Set<string>(), waiting: new Map<string, () => void>(),
  activeLimit: 2, waitingLimit: 8, waitMs: 500,
};
const managedPasswordChecks = {
  active: new Set<string>(), waiting: new Map<string, () => void>(),
  activeLimit: 4, waitingLimit: 8, waitMs: 2500,
};
const legacyPasswordChecks = {
  active: new Set<string>(), waiting: new Map<string, () => void>(),
  activeLimit: 2, waitingLimit: 4, waitMs: 300,
};
const signingIn = new Set<string>();
let activeSignInTransactions = 0;
const sessionRevocations = (userId: string | typeof users.id) =>
  and(eq(peopleAudit.targetUserId, userId), inArray(peopleAudit.action, ['recovery.break_glass_requested', 'account.deactivated']));
const sessionRevocationHistory = {
  ids: sql<string>`coalesce(string_agg(${peopleAudit.id}::text, ',' order by ${peopleAudit.id}), '')`,
};

async function admitPasswordCheck(address: string, checks: typeof legacyPasswordChecks) {
  if (checks.waiting.has(address)) throw new IdentityThrottled();
  if (!checks.active.has(address) && checks.active.size < checks.activeLimit) {
    checks.active.add(address);
    return;
  }
  if (checks.waiting.size >= checks.waitingLimit) throw new IdentityThrottled();

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      checks.waiting.delete(address);
      reject(new IdentityThrottled());
    }, checks.waitMs);
    checks.waiting.set(address, () => {
      clearTimeout(timeout);
      checks.active.add(address);
      resolve();
    });
  });
}

function releasePasswordCheck(address: string, checks: typeof legacyPasswordChecks) {
  checks.active.delete(address);
  const next = [...checks.waiting].find(([waiter]) => !checks.active.has(waiter));
  if (!next) return;
  const [waitingAddress, resume] = next;
  checks.waiting.delete(waitingAddress);
  resume();
}

async function readSignInCandidate(db: ReturnType<typeof getDb>, address: string) {
  await admitPasswordCheck(address, candidateReads);
  try {
    // Capture the account and its recovery history in the same statement snapshot.
    const [candidate] = await db.select({
      user: users,
      revocationIds: sql<string>`(${db.select(sessionRevocationHistory).from(peopleAudit)
        .where(sessionRevocations(users.id))})`,
    }).from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.active, true)))
      .where(and(eq(users.email, address), eq(users.active, true))).limit(1);
    return candidate;
  } finally {
    releasePasswordCheck(address, candidateReads);
  }
}

export async function createSession(userId: string) {
  const token = newOpaqueToken();
  await getDb().insert(sessions).values({ userId, tokenHash: tokenDigest(token), expiresAt: expiry(SESSION_DAYS * 24),
    localCredential: sql<boolean>`exists (select 1 from ${users} where ${users.id}=${userId} and ${users.managedIdentity} is null)`,
  });
  return token;
}

export async function getSession(token: string | undefined, companyId?: string) {
  if (!token) return null;
  const rows = await getDb().select({ session: sessions, user: users, membership: memberships })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId)).innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()), eq(users.active, true), eq(memberships.active, true), companyId ? eq(memberships.companyId, companyId) : undefined));
  const row = rows[0];
  if (!row || row.user.passwordChangedAt > row.session.createdAt ||
      !await linkedSessionIsCurrent(row.user, row.session.createdAt, row.session.providerAuthenticatedAt,
        row.session.localCredential, row.session.legacyManagedSession)) return null;
  return { ...row, publicUser: safeUser(row.user, row.membership as { companyId: string; role: Role }) };
}

// A valid session for another company is forbidden, not anonymous.
export async function deniedStatus(token: string | undefined) { return (await getSession(token)) ? 403 : 401; }

export async function revokeSession(token: string | undefined) {
  if (!token) return;
  await getDb().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt)));
}

export async function signIn(email: string, password: string) {
  if (!password || password.length > 200) return null;
  const address = normalizedEmail(email);
  let admitted = false;
  try {
    const identity = managedIdentity();
    const db = getDb();
    const candidate = await readSignInCandidate(db, address);
    if (!candidate) return null;
    const original = candidate.user;
    const enrolling = identity !== null && !original.managedIdentity;
    let verified: Awaited<ReturnType<typeof authenticatePassword>> = null;
    if (original.managedIdentity) {
      if (signingIn.has(address) || managedPasswordChecks.active.has(address)) throw new IdentityThrottled();
      await admitPasswordCheck(address, managedPasswordChecks);
      try {
        verified = await authenticatePassword(identity, original, password);
      } finally {
        releasePasswordCheck(address, managedPasswordChecks);
      }
    } else {
      // Give unrelated accounts a short wait without adding work to Node's shared pool.
      await admitPasswordCheck(address, legacyPasswordChecks);
      try {
        if (enrolling) {
          if (!await verifyPassword(password, original.passwordHash)) return null;
        } else verified = await authenticatePassword(identity, original, password);
      } finally {
        releasePasswordCheck(address, legacyPasswordChecks);
      }
    }
    if (!enrolling && !verified) return null;
    if (signingIn.has(address) || activeSignInTransactions >= MAX_SIGN_IN_TRANSACTIONS) throw new IdentityThrottled();
    signingIn.add(address);
    activeSignInTransactions++;
    admitted = true;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
      if (enrolling) await lockIdentity(tx, address);
      const [user] = await tx.select().from(users).where(eq(users.id, original.id)).for('no key update');
      if (!user?.active || user.email !== address || user.managedIdentity !== original.managedIdentity ||
          user.passwordHash !== original.passwordHash || user.passwordChangedAt.getTime() !== original.passwordChangedAt.getTime()) return null;
      // Read the revocation history after acquiring the user lock.
      const [currentRevocations] = await tx.select(sessionRevocationHistory).from(peopleAudit)
        .where(sessionRevocations(user.id));
      if (currentRevocations.ids !== candidate.revocationIds) return null;
      const [membership] = await tx.select().from(memberships)
        .where(and(eq(memberships.userId, user.id), eq(memberships.active, true))).limit(1).for('share');
      if (!membership) return null;
      const authentication = verified ?? await authenticatePassword(identity, user, password);
      if (!authentication) return null;
      const { credentials, providerAuthenticatedAt } = authentication;
      const createdAt = new Date();
      await requireCurrentProviderAuthentication(
        { ...user, managedIdentity: credentials.managedIdentity }, createdAt, providerAuthenticatedAt,
      );
      if (enrolling) await tx.update(users).set(credentials).where(eq(users.id, user.id));
      const token = newOpaqueToken();
      await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(token), providerAuthenticatedAt, createdAt,
        localCredential: credentials.managedIdentity === null, expiresAt: expiry(SESSION_DAYS * 24) });
      return { token, user: safeUser(user, membership as { companyId: string; role: Role }) };
    });
  } catch (error) {
    if ((error as { cause?: { code?: string } } | null)?.cause?.code === '55P03') throw new IdentityThrottled();
    throw error;
  } finally {
    if (admitted) {
      activeSignInTransactions--;
      signingIn.delete(address);
    }
  }
}

export async function requestRecovery(email: string) {
  const user = (await getDb().select().from(users).where(eq(users.email, normalizedEmail(email))))[0];
  if (!user || !user.active) return null;
  const token = newOpaqueToken();
  await getDb().transaction(async (tx) => {
    const [recovery] = await tx.insert(recoveryTokens).values({ userId: user.id, tokenHash: tokenDigest(token), expiresAt: expiry(TOKEN_HOURS) }).returning();
    const member = (await tx.select().from(memberships).where(and(eq(memberships.userId,user.id),eq(memberships.active,true))).limit(1))[0];
    if (member) await queueMail(tx, member.companyId, 'password_reset', `password-reset:${recovery.id}`, {
      email: user.email, subject: 'Reset your Relay password', preview: 'Choose a new password for your account.',
      text: `Use this link to reset your Relay password. It expires in ${TOKEN_HOURS} hours.\n\nIf you didn’t request a reset, you can ignore this email.`,
      actionUrl: `${publicOrigin()}/reset?token=${encodeURIComponent(token)}`,
      actionLabel: 'Reset password', recoveryId: recovery.id,
    });
  });
  return token;
}

export function validRecoverySecret(authorization: string | null, secret: string | undefined) {
  if (!secret || secret.length < 32) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${secret}`));
}

export async function requestBreakGlassRecovery(companyId: string) {
  return getDb().transaction(async (tx) => {
    const [company] = await tx.select({ ownerEmail: companies.ownerEmail }).from(companies).where(and(eq(companies.id, companyId), eq(companies.active, true)));
    if (!company?.ownerEmail) return false;
    const [owner] = await tx.select({ userId: users.id, email: users.email }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(users.email, normalizedEmail(company.ownerEmail)), eq(memberships.companyId, companyId)));
    if (!owner) return false;
    const now = new Date();
    const [lockedOwner] = await tx.select({ id: users.id }).from(users)
      .where(eq(users.id, owner.userId)).for('no key update');
    if (!lockedOwner) return false;
    await tx.update(recoveryTokens).set({ usedAt: now }).where(and(eq(recoveryTokens.userId, owner.userId), isNull(recoveryTokens.usedAt)));
    const token = newOpaqueToken();
    const [recovery] = await tx.insert(recoveryTokens).values({ userId: owner.userId, tokenHash: tokenDigest(token), expiresAt: expiry(TOKEN_HOURS) }).returning();
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, owner.userId), isNull(sessions.revokedAt)));
    await tx.insert(peopleAudit).values({ companyId, actorUserId: owner.userId, targetUserId: owner.userId, action: 'recovery.break_glass_requested', details: { recoveryTokenId: recovery.id, expiresAt: recovery.expiresAt.toISOString() } });
    await queueMail(tx, companyId, 'password_reset', `break-glass:${recovery.id}`, {
      email: owner.email, subject: 'Relay administrator recovery', preview: 'Recover access to your administrator account.',
      text: `Use this link to reset your Relay administrator password. It expires in ${TOKEN_HOURS} hours.`,
      actionUrl: `${publicOrigin()}/reset?token=${encodeURIComponent(token)}`,
      actionLabel: 'Reset administrator password', recoveryId: recovery.id,
    });
    return true;
  });
}

export async function resetPassword(token: string, password: string) {
  assertPassword(password);
  const result = await getDb().transaction(async (tx) => {
    const validToken = () => and(eq(recoveryTokens.tokenHash, tokenDigest(token)), isNull(recoveryTokens.usedAt), gt(recoveryTokens.expiresAt, new Date()));
    const [candidate] = await tx.select({ id: users.id, email: users.email }).from(recoveryTokens)
      .innerJoin(users, eq(users.id, recoveryTokens.userId)).where(validToken());
    if (!candidate) return false;
    const identity = managedIdentity();
    if (identity) await lockIdentity(tx, candidate.email);
    const [user] = await tx.select().from(users).where(eq(users.id, candidate.id)).for('no key update');
    if (!user || user.email !== candidate.email) return false;
    const [recovery] = await tx.select({ id: recoveryTokens.id }).from(recoveryTokens)
      .where(and(eq(recoveryTokens.userId, user.id), validToken())).for('update');
    if (!recovery) return false;
    const [breakGlass] = await tx.select({ companyId: peopleAudit.companyId }).from(peopleAudit).where(and(eq(peopleAudit.action, 'recovery.break_glass_requested'), eq(peopleAudit.targetUserId, user.id), sql`${peopleAudit.details}->>'recoveryTokenId' = ${recovery.id}`));
    if (!user.active && !breakGlass) return false;
    const credentials = await replacePassword(identity, user, password);
    const now = new Date();
    await tx.update(recoveryTokens).set({ usedAt: now }).where(eq(recoveryTokens.id, recovery.id));
    await tx.update(users).set({ ...credentials, passwordChangedAt: now }).where(eq(users.id, user.id));
    if (breakGlass) {
      await tx.update(users).set({ active: true }).where(eq(users.id, user.id));
      await tx.update(memberships).set({ active: true, role: 'admin' }).where(and(eq(memberships.userId, user.id), eq(memberships.companyId, breakGlass.companyId)));
      await tx.insert(peopleAudit).values({ companyId: breakGlass.companyId, actorUserId: user.id, targetUserId: user.id, action: 'recovery.break_glass_completed', details: { recoveryTokenId: recovery.id } });
    }
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
    return true;
  });
  return result;
}

export async function acceptInvitation(token: string, name: string, password: string) {
  if (!password) throw new Error('Password is required');
  return getDb().transaction(async (tx) => {
    const row = (await tx.select({ invitation: invitations, company: companies }).from(invitations).innerJoin(companies, eq(companies.id, invitations.companyId)).where(and(eq(invitations.tokenHash, tokenDigest(token)), isNull(invitations.usedAt), gt(invitations.expiresAt, new Date()), eq(companies.active, true))).for('update', { of: invitations }))[0];
    if (!row) return null;
    const email = normalizedEmail(row.invitation.email);
    const identity = managedIdentity();
    if (identity) await lockIdentity(tx, email);
    const [existing] = await tx.select().from(users).where(eq(users.email, email)).for('update');
    const imported = existing && (await tx.select().from(peopleAudit).where(and(eq(peopleAudit.companyId, row.invitation.companyId), eq(peopleAudit.targetUserId, existing.id), eq(peopleAudit.action, 'person.awaiting_invitation'))))[0];
    // An invitation grants a membership. It cannot replace an existing account's credentials.
    if (existing && !existing.active) throw new Error('Sign in with your existing Relay password to accept this invitation');
    const enrolling = !existing || Boolean(imported && !existing.managedIdentity);
    if (enrolling && (!name.trim() || name.length > 200)) throw new Error('Name is required');
    const account = existing ?? { email, name: name.trim(), managedIdentity: null };
    const authentication = enrolling
      ? await initializePassword(identity, account, password)
      : await authenticatePassword(identity, existing, password);
    if (!authentication) throw new Error('Sign in with your existing Relay password to accept this invitation');
    const { credentials, providerAuthenticatedAt } = authentication;
    const now = new Date();
    await requireCurrentProviderAuthentication({ ...account, managedIdentity: credentials.managedIdentity }, now, providerAuthenticatedAt);
    if (existing && (imported || credentials.managedIdentity !== existing.managedIdentity)) {
      await tx.update(users).set(imported ? { ...credentials, passwordChangedAt: now } : credentials).where(eq(users.id, existing.id));
      if (imported) await tx.update(peopleAudit).set({ action: 'person.invitation_activated' }).where(eq(peopleAudit.id, imported.id));
    }
    const user = existing ?? (await tx.insert(users).values({ email, name: name.trim(), ...credentials }).returning())[0];
    const [claimed] = await tx.update(invitations).set({ usedAt: now }).where(and(eq(invitations.id, row.invitation.id), isNull(invitations.usedAt))).returning(); if (!claimed) return null;
    await tx.insert(memberships).values({ userId: user.id, companyId: row.invitation.companyId, role: row.invitation.role }).onConflictDoUpdate({ target: [memberships.userId, memberships.companyId], set: { role: row.invitation.role, active: true } });
    const session = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(session), providerAuthenticatedAt, createdAt: now,
      localCredential: credentials.managedIdentity === null, expiresAt: expiry(SESSION_DAYS * 24) });
    return { token: session, companyId: row.invitation.companyId };
  });
}
