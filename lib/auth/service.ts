import { and, eq, exists, gt, gte, isNull, like, lt, or, sql } from 'drizzle-orm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDb, type DatabaseTransaction } from '../../db/client.ts';
import { companies, deliveryJobs, invitations, memberships, peopleAudit, recoveryTokens, sessions, users } from '../../db/schema.ts';
import { assertPassword, newOpaqueToken, tokenDigest } from './crypto.ts';
import { authenticatePassword, IdentityThrottled, initializePassword, linkedSessionIsCurrent, managedIdentity, replacePassword, tryLockIdentity } from './managed-identity.ts';
import { safeUser, type Role } from './authorization.ts';
import { deliveryJobDoneAt, publicOrigin, publicRecoveryJobPrefix, queueMail, recoveryTokenHours } from '../jobs/queue.ts';

const SESSION_DAYS = 14;
const RECOVERY_COOLDOWN_MINUTES = 5;
const MAX_SCHEDULED_RECOVERY_JOBS = 50;
// Limit how much of the shared ten-connection pool each auth flow can occupy.
const MAX_PENDING_SIGN_INS = 4;
const MAX_PENDING_GRANT_CLAIMS = 4;
const MAX_PENDING_RECOVERY_REQUESTS = 2;
const pendingSignIns = new Set<string>();
const pendingGrantClaims = new Set<string>();
const pendingRecoveryRequests = new Set<string>();
const expiry = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
const normalizedEmail = (email: string) => email.trim().toLowerCase();

function isLockTimeout(error: unknown) {
  const queryError = error as { code?: string; cause?: { code?: string } } | null;
  return queryError?.code === '55P03' || queryError?.cause?.code === '55P03';
}

async function claimGrant<T>(kind: 'invitation' | 'reset', token: string, claim: (tx: DatabaseTransaction, tokenHash: string) => Promise<T>) {
  const tokenHash = tokenDigest(token);
  const key = `${kind}:${tokenHash}`;
  if (pendingGrantClaims.size >= MAX_PENDING_GRANT_CLAIMS || pendingGrantClaims.has(key)) throw new IdentityThrottled();
  pendingGrantClaims.add(key);
  try {
    return await getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
      return claim(tx, tokenHash);
    });
  } catch (error) {
    if (isLockTimeout(error)) throw new IdentityThrottled();
    throw error;
  } finally {
    pendingGrantClaims.delete(key);
  }
}

export async function createSession(userId: string) {
  const token = newOpaqueToken();
  await getDb().insert(sessions).values({ userId, tokenHash: tokenDigest(token), expiresAt: expiry(SESSION_DAYS * 24) });
  return token;
}

export async function getSession(token: string | undefined, companyId?: string) {
  if (!token) return null;
  const rows = await getDb().select({ session: sessions, user: users, membership: memberships })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId)).innerJoin(memberships, eq(memberships.userId, users.id))
    .innerJoin(companies, eq(companies.id, memberships.companyId))
    .where(and(
      eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()),
      eq(users.active, true), eq(memberships.active, true), eq(companies.active, true),
      companyId ? eq(memberships.companyId, companyId) : undefined,
    ));
  const row = rows[0];
  if (!row || row.user.passwordChangedAt > row.session.createdAt || !await linkedSessionIsCurrent(row.user, row.session.createdAt)) return null;
  return { ...row, publicUser: safeUser(row.user, row.membership as { companyId: string; role: Role }) };
}

// A valid session for another company is forbidden, not anonymous.
export async function deniedStatus(token: string | undefined) { return (await getSession(token)) ? 403 : 401; }

export async function revokeSession(token: string | undefined) {
  if (!token) return;
  await getDb().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt)));
}

function activeSignInMembership(db: Pick<DatabaseTransaction, 'select'>, userId: string | typeof users.id) {
  return db.select({ membership: memberships }).from(memberships).innerJoin(companies, eq(companies.id, memberships.companyId))
    .where(and(eq(memberships.userId, userId), eq(memberships.active, true), eq(companies.active, true)));
}

export async function signIn(email: string, password: string) {
  if (!password || password.length > 200) return null;
  const address = normalizedEmail(email);
  if (pendingSignIns.size >= MAX_PENDING_SIGN_INS || pendingSignIns.has(address)) throw new IdentityThrottled();
  pendingSignIns.add(address);
  try {
    const identity = managedIdentity();
    const db = getDb();
    // Keep PostgreSQL's full timestamp precision for the credential recheck.
    const credentialState = { user: users, passwordEpoch: sql<string>`${users.passwordChangedAt}::text` };
    const [candidate] = await db.select(credentialState).from(users).where(and(
      eq(users.email, address), eq(users.active, true), exists(activeSignInMembership(db, users.id)),
    ));
    if (!candidate) return null;
    const original = candidate.user;
    // A provider cutoff that advances during sign-in must still apply to this session.
    const verificationStartedAt = new Date();
    if (!await authenticatePassword(original.managedIdentity ? identity : null, original, password)) return null;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
      if (identity && !await tryLockIdentity(tx, address)) throw new IdentityThrottled();
      const [current] = await tx.select(credentialState).from(users).where(eq(users.id, original.id)).for('update');
      if (!current) return null;
      const { user, passwordEpoch } = current;
      if (!user.active || user.email !== address || passwordEpoch !== candidate.passwordEpoch ||
          user.managedIdentity !== original.managedIdentity || user.passwordHash !== original.passwordHash) return null;
      const [row] = await activeSignInMembership(tx, user.id).limit(1);
      if (!row) return null;

      if (identity && !user.managedIdentity) {
        const enrolled = await initializePassword(identity, user, password);
        await tx.update(users).set(enrolled).where(eq(users.id, user.id));
      }
      const token = newOpaqueToken();
      await tx.insert(sessions).values({
        userId: user.id, tokenHash: tokenDigest(token), expiresAt: expiry(SESSION_DAYS * 24),
        createdAt: user.managedIdentity ? verificationStartedAt : new Date(),
      });
      return { token, user: safeUser(user, row.membership as { companyId: string; role: Role }) };
    });
  } catch (error) {
    if (isLockTimeout(error)) throw new IdentityThrottled();
    throw error;
  } finally {
    pendingSignIns.delete(address);
  }
}

async function issueRecoveryToken(
  tx: DatabaseTransaction, userId: string, token: string,
  binding?: { breakGlassCompanyId: string; breakGlassOwnerVersion: number },
) {
  // Copy the locked user's credential epoch in PostgreSQL to preserve timestamp precision.
  const passwordChangedAt = tx.select({ epoch: users.passwordChangedAt }).from(users).where(eq(users.id, userId));
  const [recovery] = await tx.insert(recoveryTokens).values({
    userId, tokenHash: tokenDigest(token), passwordChangedAt: sql`(${passwordChangedAt})`,
    createdAt: sql`statement_timestamp()`,
    expiresAt: sql`statement_timestamp() + ${recoveryTokenHours}::int * interval '1 hour'`,
    ...binding,
  }).returning();
  return recovery;
}

function invalidateRecoveryTokens(tx: DatabaseTransaction, userId: string, now: Date) {
  return tx.update(recoveryTokens).set({ usedAt: now }).where(and(eq(recoveryTokens.userId, userId), isNull(recoveryTokens.usedAt)));
}

function recoveryMatchesPasswordEpoch() {
  // Links issued before epoch binding use their issuance time.
  return or(
    eq(recoveryTokens.passwordChangedAt, users.passwordChangedAt),
    and(isNull(recoveryTokens.passwordChangedAt), gte(recoveryTokens.createdAt, users.passwordChangedAt)),
  );
}

async function recoveryMembership(tx: DatabaseTransaction, userId: string) {
  const [member] = await tx.select({ companyId: memberships.companyId }).from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.active, true))).limit(1);
  return member;
}

export async function requestRecovery(email: string) {
  const address = normalizedEmail(email);
  if (pendingRecoveryRequests.size >= MAX_PENDING_RECOVERY_REQUESTS || pendingRecoveryRequests.has(address)) return null;
  pendingRecoveryRequests.add(address);
  try {
    return await queuePublicRecovery(address);
  } catch (error) {
    if (isLockTimeout(error)) return null;
    throw error;
  } finally {
    pendingRecoveryRequests.delete(address);
  }
}

async function queuePublicRecovery(address: string) {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
    const [user] = await tx.select({ id: users.id, email: users.email, active: users.active }).from(users)
      .where(eq(users.email, address)).for('no key update', { skipLocked: true });
    if (!user?.active) return null;
    const member = await recoveryMembership(tx, user.id);
    if (!member) return null;

    const account = eq(recoveryTokens.userId, user.id);
    const live = and(isNull(recoveryTokens.usedAt), gt(recoveryTokens.expiresAt, sql`statement_timestamp()`));
    // Read the owner binding without taking a company lock after the user lock.
    const ownerBinding = exists(tx.select({ id: companies.id }).from(companies)
      .innerJoin(memberships, eq(memberships.companyId, companies.id))
      .where(and(
        eq(companies.id, recoveryTokens.breakGlassCompanyId), eq(companies.active, true),
        eq(companies.recoveryOwnerVersion, recoveryTokens.breakGlassOwnerVersion),
        eq(sql`lower(btrim(${companies.ownerEmail}))`, user.email),
        eq(memberships.userId, user.id),
      )));
    const [blocked] = await tx.select({ id: recoveryTokens.id }).from(recoveryTokens)
      .innerJoin(users, eq(users.id, recoveryTokens.userId))
      .where(and(account, or(
        gt(recoveryTokens.createdAt, sql`statement_timestamp() - ${RECOVERY_COOLDOWN_MINUTES}::int * interval '1 minute'`),
        and(live, ownerBinding, recoveryMatchesPasswordEpoch()),
      ))).limit(1);
    if (blocked) return null;

    // Serialize the capacity check and enqueue across replicas, with the transaction's lock timeout.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('relay-public-password-reset'))`);
    const [full] = await tx.select({ id: deliveryJobs.id }).from(deliveryJobs).where(and(
      eq(deliveryJobs.kind, 'password_reset'), like(deliveryJobs.eventKey, publicRecoveryJobPrefix + '%'),
      lt(deliveryJobs.nextAt, deliveryJobDoneAt),
    )).limit(1).offset(MAX_SCHEDULED_RECOVERY_JOBS - 1);
    if (full) return null;

    await tx.update(recoveryTokens).set({ usedAt: sql`statement_timestamp()` }).where(and(
      account, live, isNull(recoveryTokens.breakGlassCompanyId),
    ));
    const token = newOpaqueToken();
    const recovery = await issueRecoveryToken(tx, user.id, token);
    await queueMail(tx, member.companyId, 'password_reset', publicRecoveryJobPrefix + recovery.id, {
      email: user.email, subject: 'Reset your Neander IT Service Desk password', preview: 'Choose a new password for your account.',
      text: `Use this link to reset your Neander IT Service Desk password. It expires in ${recoveryTokenHours} hours.\n\nIf you didn’t request a reset, you can ignore this email.`,
      actionUrl: `${publicOrigin()}/reset?token=${encodeURIComponent(token)}`,
      actionLabel: 'Reset password', recoveryId: recovery.id,
    });
    return token;
  });
}

export function validRecoverySecret(authorization: string | null, secret: string | undefined) {
  if (!secret || secret.length < 32) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${secret}`));
}

export async function requestBreakGlassRecovery(companyId: string) {
  return getDb().transaction(async (tx) => {
    const [company] = await tx.select({ ownerEmail: companies.ownerEmail, ownerVersion: companies.recoveryOwnerVersion })
      .from(companies).where(and(eq(companies.id, companyId), eq(companies.active, true))).for('no key update');
    if (!company?.ownerEmail) return false;
    const [owner] = await tx.select({ userId: users.id, email: users.email }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(users.email, normalizedEmail(company.ownerEmail)), eq(memberships.companyId, companyId), eq(memberships.awaitingInvitation, false)))
      .for('no key update', { of: users });
    if (!owner) return false;
    const now = new Date();
    await invalidateRecoveryTokens(tx, owner.userId, now);
    const token = newOpaqueToken();
    const recovery = await issueRecoveryToken(tx, owner.userId, token, {
      breakGlassCompanyId: companyId, breakGlassOwnerVersion: company.ownerVersion,
    });
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, owner.userId), isNull(sessions.revokedAt)));
    await tx.insert(peopleAudit).values({ companyId, actorUserId: owner.userId, targetUserId: owner.userId, action: 'recovery.break_glass_requested', details: { recoveryTokenId: recovery.id, expiresAt: recovery.expiresAt.toISOString() } });
    await queueMail(tx, companyId, 'password_reset', `break-glass:${recovery.id}`, {
      email: owner.email, subject: 'Neander IT Service Desk administrator recovery', preview: 'Recover access to your administrator account.',
      text: `Use this link to reset your Neander IT Service Desk administrator password. It expires in ${recoveryTokenHours} hours.`,
      actionUrl: `${publicOrigin()}/reset?token=${encodeURIComponent(token)}`,
      actionLabel: 'Reset administrator password', recoveryId: recovery.id,
    });
    return true;
  });
}

export async function resetPassword(token: string, password: string) {
  assertPassword(password);
  return claimGrant('reset', token, async (tx, tokenHash) => {
    const unclaimed = () => and(eq(recoveryTokens.tokenHash, tokenHash), isNull(recoveryTokens.usedAt), gt(recoveryTokens.expiresAt, new Date()));
    const [candidate] = await tx.select({ userId: users.id, email: users.email, companyId: recoveryTokens.breakGlassCompanyId }).from(recoveryTokens)
      .innerJoin(users, eq(users.id, recoveryTokens.userId)).where(unclaimed());
    if (!candidate) return false;

    // Match issuance's company-before-user lock order and serialize with owner changes.
    const { companyId } = candidate;
    const company = companyId ? (await tx.select({ ownerEmail: companies.ownerEmail, ownerVersion: companies.recoveryOwnerVersion })
      .from(companies).where(and(eq(companies.id, companyId), eq(companies.active, true))).for('no key update'))[0] : undefined;
    if (companyId && !company?.ownerEmail) return false;

    const identity = managedIdentity();
    if (identity && !await tryLockIdentity(tx, candidate.email)) throw new IdentityThrottled();
    const [user] = await tx.select().from(users).where(eq(users.id, candidate.userId)).for('no key update');
    if (!user) return false;
    // Re-read after locking the user.
    const [recovery] = await tx.select({
      id: recoveryTokens.id, companyId: recoveryTokens.breakGlassCompanyId, ownerVersion: recoveryTokens.breakGlassOwnerVersion,
    }).from(recoveryTokens)
      .innerJoin(users, eq(users.id, recoveryTokens.userId))
      .where(and(unclaimed(), eq(recoveryTokens.userId, user.id), recoveryMatchesPasswordEpoch()));
    if (!recovery || recovery.companyId !== companyId) return false;
    const ownerMembership = companyId ? and(eq(memberships.userId, user.id), eq(memberships.companyId, companyId), eq(memberships.awaitingInvitation, false)) : undefined;
    if (ownerMembership) {
      if (!company?.ownerEmail || company.ownerVersion !== recovery.ownerVersion || user.email !== normalizedEmail(company.ownerEmail)) return false;
      const [member] = await tx.select({ userId: memberships.userId }).from(memberships).where(ownerMembership).for('no key update');
      if (!member) return false;
    } else {
      if (!user.active || recovery.ownerVersion !== null || !await recoveryMembership(tx, user.id)) return false;
      // Audit history can disqualify a legacy grant, but never authorize a reset.
      const [legacy] = await tx.select({ id: peopleAudit.id }).from(peopleAudit).where(and(
        eq(peopleAudit.action, 'recovery.break_glass_requested'), sql`${peopleAudit.details}->>'recoveryTokenId' = ${recovery.id}`,
      )).limit(1);
      if (legacy) return false;
    }
    const credentials = await replacePassword(identity, user, password);
    const now = new Date();
    await invalidateRecoveryTokens(tx, user.id, now);
    await tx.update(users).set({ ...credentials, passwordChangedAt: now }).where(eq(users.id, user.id));
    if (companyId && ownerMembership) {
      await tx.update(users).set({ active: true }).where(eq(users.id, user.id));
      await tx.update(memberships).set({ active: true, role: 'admin' }).where(ownerMembership);
      await tx.insert(peopleAudit).values({ companyId, actorUserId: user.id, targetUserId: user.id, action: 'recovery.break_glass_completed', details: { recoveryTokenId: recovery.id } });
    }
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
    return true;
  });
}

export async function acceptInvitation(token: string, name: string, password: string) {
  if (!password) throw new Error('Password is required');
  return claimGrant('invitation', token, async (tx, tokenHash) => {
    const unclaimed = () => and(eq(invitations.tokenHash, tokenHash), isNull(invitations.usedAt), gt(invitations.expiresAt, new Date()));
    const [candidate] = await tx.select({ email: invitations.email }).from(invitations).where(unclaimed());
    if (!candidate) return null;
    const email = normalizedEmail(candidate.email);
    if (!await tryLockIdentity(tx, email)) throw new IdentityThrottled();
    // The People update also locks this user before changing membership or invalidating invitations.
    const [existing] = await tx.select().from(users).where(eq(users.email, email)).for('no key update');
    const [invitation] = await tx.select({ id: invitations.id, role: invitations.role, companyId: invitations.companyId })
      .from(invitations).innerJoin(companies, eq(companies.id, invitations.companyId))
      .where(and(unclaimed(), eq(companies.active, true))).for('update', { of: invitations });
    if (!invitation) return null;
    const { companyId, role } = invitation;
    const accountMemberships = existing ? await tx.select().from(memberships).where(eq(memberships.userId, existing.id)) : [];
    const membership = accountMemberships.find((member) => member.companyId === companyId);
    const pending = membership?.awaitingInvitation === true;
    if (membership && (membership.invitationEnrollmentBlocked || membership.role !== role || (!membership.active && !pending))) return null;
    const pendingOnly = accountMemberships.length > 0 && accountMemberships.every((member) => member.awaitingInvitation);
    if (pendingOnly && !pending) return null;
    // An invitation grants a membership. It cannot replace an existing account's credentials.
    if (existing && !existing.active && !pendingOnly) throw new Error('Sign in with your existing Neander IT Service Desk password to accept this invitation');
    const enrolling = !existing || (pendingOnly && !existing.managedIdentity);
    if (enrolling && (!name.trim() || name.length > 200)) throw new Error('Name is required');
    const identity = managedIdentity();
    const credentials = enrolling
      ? await initializePassword(identity, existing ?? { email, name: name.trim(), managedIdentity: null }, password)
      : await authenticatePassword(identity, existing, password);
    if (!credentials) throw new Error('Sign in with your existing Neander IT Service Desk password to accept this invitation');
    const now = new Date();
    if (existing && (pendingOnly || credentials.managedIdentity !== existing.managedIdentity)) {
      await tx.update(users).set(pendingOnly ? { ...credentials, active: true, passwordChangedAt: now } : credentials).where(eq(users.id, existing.id));
      if (pendingOnly) await invalidateRecoveryTokens(tx, existing.id, now);
    }
    const user = existing ?? (await tx.insert(users).values({ email, name: name.trim(), ...credentials }).returning())[0];
    await tx.update(invitations).set({ usedAt: now }).where(eq(invitations.id, invitation.id));
    if (!membership) await tx.insert(memberships).values({ userId: user.id, companyId, role });
    if (pending) {
      await tx.update(memberships).set({ active: true, awaitingInvitation: false })
        .where(and(eq(memberships.userId, user.id), eq(memberships.companyId, companyId)));
      await tx.update(peopleAudit).set({ action: 'person.invitation_activated' })
        .where(and(eq(peopleAudit.companyId, companyId), eq(peopleAudit.targetUserId, user.id), eq(peopleAudit.action, 'person.awaiting_invitation')));
    }
    const session = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(session), createdAt: new Date(), expiresAt: expiry(SESSION_DAYS * 24) });
    return { token: session, companyId };
  });
}
