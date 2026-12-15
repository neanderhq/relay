import { and, eq, exists, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDb } from '../../db/client.ts';
import { companies, deliveryJobs, invitations, memberships, peopleAudit, recoveryTokens, sessions, users } from '../../db/schema.ts';
import { assertPassword, newOpaqueToken, tokenDigest } from './crypto.ts';
import { authenticatePassword, initializePassword, linkedSessionIsCurrent, lockIdentity, managedIdentity, replacePassword } from './managed-identity.ts';
import { safeUser, type Role } from './authorization.ts';
import { deliveryJobDoneAt, publicOrigin, queueMail } from '../jobs/queue.ts';

const SESSION_DAYS = 14;
const TOKEN_HOURS = 2;
const RECOVERY_COOLDOWN_MINUTES = 5;
const MAX_PENDING_PUBLIC_RECOVERY_JOBS = 50;
const expiry = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
const normalizedEmail = (email: string) => email.trim().toLowerCase();

export async function createSession(userId: string) {
  const token = newOpaqueToken();
  await getDb().insert(sessions).values({ userId, tokenHash: tokenDigest(token), expiresAt: expiry(SESSION_DAYS * 24) });
  return token;
}

export async function getSession(token: string | undefined, companyId?: string) {
  if (!token) return null;
  const rows = await getDb().select({ session: sessions, user: users, membership: memberships })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId)).innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()), eq(users.active, true), eq(memberships.active, true), companyId ? eq(memberships.companyId, companyId) : undefined));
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

export async function signIn(email: string, password: string) {
  if (!password || password.length > 200) return null;
  const identity = managedIdentity();
  const address = normalizedEmail(email);
  return getDb().transaction(async (tx) => {
    if (identity) await lockIdentity(tx, address);
    const [user] = await tx.select().from(users).where(eq(users.email, address)).for('update');
    if (!user?.active) return null;
    const [membership] = await tx.select().from(memberships).where(and(eq(memberships.userId, user.id), eq(memberships.active, true)));
    if (!membership) return null;
    const credentials = await authenticatePassword(identity, user, password);
    if (!credentials) return null;
    if (credentials.managedIdentity !== user.managedIdentity) await tx.update(users).set(credentials).where(eq(users.id, user.id));
    const token = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(token), createdAt: new Date(), expiresAt: expiry(SESSION_DAYS * 24) });
    return { token, user: safeUser(user, membership as { companyId: string; role: Role }) };
  });
}

export async function requestRecovery(email: string) {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '250ms'`);
    const [user] = await tx.select({ id: users.id, email: users.email }).from(users)
      .where(and(eq(users.email, normalizedEmail(email)), eq(users.active, true))).for('no key update');
    if (!user) return null;
    const [member] = await tx.select({ companyId: memberships.companyId }).from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.active, true))).limit(1);
    if (!member) return null;

    const unused = and(eq(recoveryTokens.userId, user.id), isNull(recoveryTokens.usedAt));
    const live = and(unused, gt(recoveryTokens.expiresAt, sql`statement_timestamp()`));
    const breakGlass = tx.select({ id: peopleAudit.id }).from(peopleAudit).where(and(
      eq(peopleAudit.targetUserId, user.id), eq(peopleAudit.action, 'recovery.break_glass_requested'),
      sql`${peopleAudit.details}->>'recoveryTokenId' = ${recoveryTokens.id}::text`,
    ));
    const [blocked] = await tx.select({ id: recoveryTokens.id }).from(recoveryTokens).where(and(
      eq(recoveryTokens.userId, user.id),
      or(
        gt(recoveryTokens.createdAt, sql`statement_timestamp() - ${RECOVERY_COOLDOWN_MINUTES}::int * interval '1 minute'`),
        and(live, exists(breakGlass)),
      ),
    )).limit(1);
    if (blocked) return null;

    // The account lock covers the cooldown. Serialize the capacity check and enqueue across accounts.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('relay-public-password-reset'))`);
    const publicReset = and(eq(deliveryJobs.kind, 'password_reset'), sql`${deliveryJobs.eventKey} LIKE 'password-reset:%'`);
    const awaitingSubmission = and(isNull(deliveryJobs.managedRequest), eq(deliveryJobs.managedReceiptSeen, false));
    // Bound the unsent backlog. Once a request is frozen, reconciliation only occupies a slot for the link's lifetime.
    const [queueFull] = await tx.select({ id: deliveryJobs.id }).from(deliveryJobs)
      .where(and(publicReset, lt(deliveryJobs.nextAt, deliveryJobDoneAt),
        or(awaitingSubmission, gt(deliveryJobs.createdAt, sql`statement_timestamp() - ${TOKEN_HOURS}::int * interval '1 hour'`))))
      .limit(1).offset(MAX_PENDING_PUBLIC_RECOVERY_JOBS - 1);
    if (queueFull) return null;

    const token = newOpaqueToken();
    await tx.update(recoveryTokens).set({ usedAt: sql`statement_timestamp()` }).where(live);
    const previousJobs = tx.select({ eventKey: sql<string>`'password-reset:' || ${recoveryTokens.id}::text` })
      .from(recoveryTokens).where(eq(recoveryTokens.userId, user.id));
    // Clearing the claim prevents a worker that has yet to freeze its request from submitting this job.
    await tx.update(deliveryJobs).set({ status: 'superseded', managedClaim: null, nextAt: deliveryJobDoneAt,
      lastError: 'A newer password reset link was issued' })
      .where(and(publicReset, inArray(deliveryJobs.eventKey, previousJobs), awaitingSubmission,
        inArray(deliveryJobs.status, ['pending', 'processing', 'failed', 'not_configured'])));
    const [recovery] = await tx.insert(recoveryTokens).values({
      userId: user.id, tokenHash: tokenDigest(token), createdAt: sql`statement_timestamp()`,
      expiresAt: sql`statement_timestamp() + ${TOKEN_HOURS}::int * interval '1 hour'`,
    }).returning({ id: recoveryTokens.id });
    await queueMail(tx, member.companyId, 'password_reset', `password-reset:${recovery.id}`, {
      email: user.email, subject: 'Reset your Relay password', preview: 'Choose a new password for your account.',
      text: `Use this link to reset your Relay password. It expires in ${TOKEN_HOURS} hours.\n\nIf you didn’t request a reset, you can ignore this email.`,
      actionUrl: `${publicOrigin()}/reset?token=${encodeURIComponent(token)}`,
      actionLabel: 'Reset password', recoveryId: recovery.id,
    });
    return token;
  }, { isolationLevel: 'read committed' }).catch((error: unknown) => {
    // Drizzle wraps query failures. The transaction has rolled back by the time this handler runs.
    const cause = error instanceof Error ? error.cause : undefined;
    const failure = cause ?? error;
    if (typeof failure === 'object' && failure !== null && 'code' in failure && failure.code === '55P03') return null;
    throw error;
  });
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
      .where(and(eq(users.email, normalizedEmail(company.ownerEmail)), eq(memberships.companyId, companyId)))
      .for('no key update', { of: users });
    if (!owner) return false;
    const now = new Date();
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
    const tokenHash = tokenDigest(token);
    const usableToken = () => and(eq(recoveryTokens.tokenHash, tokenHash), isNull(recoveryTokens.usedAt),
      gt(recoveryTokens.expiresAt, sql`statement_timestamp()`));
    const [candidate] = await tx.select({ userId: users.id, email: users.email }).from(recoveryTokens)
      .innerJoin(users, eq(users.id, recoveryTokens.userId)).where(usableToken());
    if (!candidate) return false;
    const identity = managedIdentity();
    if (identity) await lockIdentity(tx, candidate.email);
    // Issuance and account deactivation take the user lock before updating grants.
    const [user] = await tx.select().from(users).where(eq(users.id, candidate.userId)).for('no key update');
    if (!user) return false;
    const [grant] = await tx.select({ id: recoveryTokens.id }).from(recoveryTokens)
      .where(and(usableToken(), eq(recoveryTokens.userId, user.id))).for('update');
    if (!grant) return false;
    const [breakGlass] = await tx.select({ companyId: peopleAudit.companyId }).from(peopleAudit).where(and(eq(peopleAudit.action, 'recovery.break_glass_requested'), eq(peopleAudit.targetUserId, user.id), sql`${peopleAudit.details}->>'recoveryTokenId' = ${grant.id}`));
    if (!user.active && !breakGlass) return false;
    const credentials = await replacePassword(identity, user, password);
    const now = new Date();
    await tx.update(recoveryTokens).set({ usedAt: now }).where(eq(recoveryTokens.id, grant.id));
    await tx.update(users).set({ ...credentials, passwordChangedAt: now }).where(eq(users.id, user.id));
    if (breakGlass) {
      await tx.update(users).set({ active: true }).where(eq(users.id, user.id));
      await tx.update(memberships).set({ active: true, role: 'admin' }).where(and(eq(memberships.userId, user.id), eq(memberships.companyId, breakGlass.companyId)));
      await tx.insert(peopleAudit).values({ companyId: breakGlass.companyId, actorUserId: user.id, targetUserId: user.id, action: 'recovery.break_glass_completed', details: { recoveryTokenId: grant.id } });
    }
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
    return true;
  });
  return result;
}

export async function acceptInvitation(token: string, name: string, password: string) {
  if (!password) throw new Error('Password is required');
  return getDb().transaction(async (tx) => {
    const tokenHash = tokenDigest(token);
    const unclaimed = () => and(eq(invitations.tokenHash, tokenHash), isNull(invitations.usedAt), gt(invitations.expiresAt, new Date()));
    const [candidate] = await tx.select({ email: invitations.email }).from(invitations).where(unclaimed());
    if (!candidate) return null;
    const email = normalizedEmail(candidate.email);
    await lockIdentity(tx, email);
    // The People update also locks this user before changing membership or invalidating invitations.
    const [existing] = await tx.select().from(users).where(eq(users.email, email)).for('no key update');
    const [invitation] = await tx.select({ id: invitations.id, role: invitations.role, companyId: invitations.companyId })
      .from(invitations).innerJoin(companies, eq(companies.id, invitations.companyId))
      .where(and(unclaimed(), eq(companies.active, true))).for('update', { of: invitations });
    if (!invitation) return null;
    const { companyId, role } = invitation;
    const [membership] = existing ? await tx.select().from(memberships)
      .where(and(eq(memberships.userId, existing.id), eq(memberships.companyId, companyId))) : [];
    if (membership && (!membership.active || membership.role !== role)) return null;
    const [imported] = existing && membership ? await tx.select().from(peopleAudit)
      .where(and(eq(peopleAudit.companyId, companyId), eq(peopleAudit.targetUserId, existing.id), eq(peopleAudit.action, 'person.awaiting_invitation'))) : [];
    // An invitation grants a membership. It cannot replace an existing account's credentials.
    if (existing && !existing.active) throw new Error('Sign in with your existing Relay password to accept this invitation');
    const enrolling = !existing || Boolean(imported && !existing.managedIdentity);
    if (enrolling && (!name.trim() || name.length > 200)) throw new Error('Name is required');
    const identity = managedIdentity();
    const credentials = enrolling
      ? await initializePassword(identity, existing ?? { email, name: name.trim(), managedIdentity: null }, password)
      : await authenticatePassword(identity, existing, password);
    if (!credentials) throw new Error('Sign in with your existing Relay password to accept this invitation');
    const now = new Date();
    if (existing && (imported || credentials.managedIdentity !== existing.managedIdentity)) {
      await tx.update(users).set(imported ? { ...credentials, passwordChangedAt: now } : credentials).where(eq(users.id, existing.id));
      if (imported) await tx.update(peopleAudit).set({ action: 'person.invitation_activated' }).where(eq(peopleAudit.id, imported.id));
    }
    const user = existing ?? (await tx.insert(users).values({ email, name: name.trim(), ...credentials }).returning())[0];
    await tx.update(invitations).set({ usedAt: now }).where(eq(invitations.id, invitation.id));
    if (!membership) await tx.insert(memberships).values({ userId: user.id, companyId, role });
    const session = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(session), createdAt: new Date(), expiresAt: expiry(SESSION_DAYS * 24) });
    return { token: session, companyId };
  });
}
