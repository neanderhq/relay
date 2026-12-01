import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDb } from '../../db/client.ts';
import { companies, invitations, memberships, peopleAudit, recoveryTokens, sessions, users } from '../../db/schema.ts';
import { assertPassword, hashPassword, newOpaqueToken, tokenDigest, verifyPassword } from './crypto.ts';
import { safeUser, type Role } from './authorization.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';

const SESSION_DAYS = 14;
const TOKEN_HOURS = 2;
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
  if (!row || row.user.passwordChangedAt > row.session.createdAt) return null;
  return { ...row, publicUser: safeUser(row.user, row.membership as { companyId: string; role: Role }) };
}

// A valid session for another company is forbidden, not anonymous.
export async function deniedStatus(token: string | undefined) { return (await getSession(token)) ? 403 : 401; }

export async function revokeSession(token: string | undefined) {
  if (!token) return;
  await getDb().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.tokenHash, tokenDigest(token)), isNull(sessions.revokedAt)));
}

export async function signIn(email: string, password: string) {
  const row = (await getDb().select().from(users).where(eq(users.email, normalizedEmail(email))))[0];
  if (!row || !row.active || !(await verifyPassword(password, row.passwordHash))) return null;
  const membership = (await getDb().select().from(memberships).where(and(eq(memberships.userId, row.id), eq(memberships.active, true))))[0];
  if (!membership) return null;
  return { token: await createSession(row.id), user: safeUser(row, membership as { companyId: string; role: Role }) };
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
    const row = (await tx.select({ recovery: recoveryTokens, user: users }).from(recoveryTokens).innerJoin(users, eq(users.id, recoveryTokens.userId)).where(and(eq(recoveryTokens.tokenHash, tokenDigest(token)), isNull(recoveryTokens.usedAt), gt(recoveryTokens.expiresAt, new Date()))).for('update', { of: recoveryTokens }))[0];
    if (!row) return false;
    const now = new Date();
    const [breakGlass] = await tx.select({ companyId: peopleAudit.companyId }).from(peopleAudit).where(and(eq(peopleAudit.action, 'recovery.break_glass_requested'), eq(peopleAudit.targetUserId, row.user.id), sql`${peopleAudit.details}->>'recoveryTokenId' = ${row.recovery.id}`));
    if (!row.user.active && !breakGlass) return false;
    await tx.update(recoveryTokens).set({ usedAt: now }).where(and(eq(recoveryTokens.id, row.recovery.id), isNull(recoveryTokens.usedAt)));
    await tx.update(users).set({ passwordHash: await hashPassword(password), passwordChangedAt: now }).where(eq(users.id, row.user.id));
    if (breakGlass) {
      await tx.update(users).set({ active: true }).where(eq(users.id, row.user.id));
      await tx.update(memberships).set({ active: true, role: 'admin' }).where(and(eq(memberships.userId, row.user.id), eq(memberships.companyId, breakGlass.companyId)));
      await tx.insert(peopleAudit).values({ companyId: breakGlass.companyId, actorUserId: row.user.id, targetUserId: row.user.id, action: 'recovery.break_glass_completed', details: { recoveryTokenId: row.recovery.id } });
    }
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, row.user.id), isNull(sessions.revokedAt)));
    return true;
  });
  return result;
}

export async function acceptInvitation(token: string, name: string, password: string) {
  if (!password) throw new Error('Password is required');
  return getDb().transaction(async (tx) => {
    const row = (await tx.select({ invitation: invitations, company: companies }).from(invitations).innerJoin(companies, eq(companies.id, invitations.companyId)).where(and(eq(invitations.tokenHash, tokenDigest(token)), isNull(invitations.usedAt), gt(invitations.expiresAt, new Date()), eq(companies.active, true))).for('update', { of: invitations }))[0];
    if (!row) return null;
    const now = new Date();
    const existing = (await tx.select().from(users).where(eq(users.email, normalizedEmail(row.invitation.email))).for('update'))[0];
    const imported = existing && (await tx.select().from(peopleAudit).where(and(eq(peopleAudit.companyId, row.invitation.companyId), eq(peopleAudit.targetUserId, existing.id), eq(peopleAudit.action, 'person.awaiting_invitation'))))[0];
    // An invitation grants a membership; it never resets an existing account's credentials, so the holder must prove the current password.
    if (existing && (!existing.active || (!imported && !(await verifyPassword(password, existing.passwordHash))))) throw new Error('Sign in with your existing Relay password to accept this invitation');
    if (!existing || imported) { assertPassword(password); if (!name.trim() || name.length > 200) throw new Error('Name is required'); }
    if (imported && existing) { await tx.update(users).set({ passwordHash: await hashPassword(password), passwordChangedAt: now }).where(eq(users.id, existing.id)); await tx.update(peopleAudit).set({ action: 'person.invitation_activated' }).where(eq(peopleAudit.id, imported.id)); }
    const user = existing ?? (await tx.insert(users).values({ email: normalizedEmail(row.invitation.email), name: name.trim(), passwordHash: await hashPassword(password) }).returning())[0];
    const [claimed] = await tx.update(invitations).set({ usedAt: now }).where(and(eq(invitations.id, row.invitation.id), isNull(invitations.usedAt))).returning(); if (!claimed) return null;
    await tx.insert(memberships).values({ userId: user.id, companyId: row.invitation.companyId, role: row.invitation.role }).onConflictDoUpdate({ target: [memberships.userId, memberships.companyId], set: { role: row.invitation.role, active: true } });
    const session = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(session), createdAt: new Date(), expiresAt: expiry(SESSION_DAYS * 24) });
    return { token: session, companyId: row.invitation.companyId };
  });
}
