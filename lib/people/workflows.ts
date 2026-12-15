import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { employeeImports, invitations, memberships, peopleAudit, users, departments, sites, groups } from '../../db/schema.ts';
import { hashPassword, newOpaqueToken, tokenDigest } from '../auth/crypto.ts';
import { AWAITING_INVITATION } from '../auth/invitation-state.ts';
import type { Role } from '../auth/authorization.ts';
import { ConflictError, NotFoundError } from '../validation.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';
import { canManageRole } from './service.ts';
import { previewEmployeeCsv } from './csv.ts';

export async function inviteInTransaction(tx: DatabaseExecutor, companyId: string, actorUserId: string, email: string, role: Role, key: string) {
  const token = newOpaqueToken();
  const invitationHours = 48;
  const [invitation] = await tx.insert(invitations).values({ companyId, email, role, invitedBy: actorUserId, tokenHash: tokenDigest(token), expiresAt: new Date(Date.now() + invitationHours * 3600000) }).returning();
  await queueMail(tx, companyId, 'invitation', key, {
    email, subject: 'Invitation to Relay', preview: 'Accept your invitation to the service desk.',
    text: `You’ve been invited to join Relay. This invitation expires in ${invitationHours} hours.`,
    actionUrl: `${publicOrigin()}/invitations/accept?token=${encodeURIComponent(token)}`,
    actionLabel: 'Accept invitation', invitationId: invitation.id, tokenHash: invitation.tokenHash,
  });
  await tx.insert(peopleAudit).values({ companyId, actorUserId, action: 'invitation.queued', details: { invitationId: invitation.id, email, role } });
  return { id: invitation.id, email, role, expiresAt: invitation.expiresAt, delivery: 'queued' };
}
export async function sendInvitation(companyId: string, actorUserId: string, actorRole: Role, email: string, role: Role) {
  email = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Invalid email');
  if (!canManageRole(actorRole, role)) throw new Error('Role is not permitted');
  return getDb().transaction(async (tx) => {
    // Serialize issuance for an existing member with membership changes that invalidate grants.
    await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).for('no key update');
    return inviteInTransaction(tx, companyId, actorUserId, email, role, `invitation:${randomUUID()}`);
  });
}
async function validateRows(tx: DatabaseExecutor, companyId: string, actorRole: Role, rows: ReturnType<typeof previewEmployeeCsv>) {
  const existing = await tx.select({ email: users.email }).from(users).where(inArray(users.email, rows.map((r) => r.values[0]).filter(Boolean)));
  const emails = new Set(existing.map((r) => r.email));
  const directory = await Promise.all([departments, sites, groups].map((table) => tx.select({ name: table.name }).from(table).where(and(eq(table.companyId, companyId), eq(table.active, true)))));
  return rows.map((row) => {
    const errors = [...row.errors];
    if (emails.has(row.values[0])) errors.push('Email already exists');
    if (!canManageRole(actorRole, row.values[2] as Role)) errors.push('Role is not permitted');
    for (let i = 0; i < 3; i++) if (row.values[i + 3] && !directory[i].some((r) => r.name === row.values[i + 3])) errors.push(`Unknown ${['department', 'site', 'group'][i]}`);
    return { ...row, errors };
  });
}
export async function previewImport(companyId: string, actorUserId: string, actorRole: Role, csv: string, idempotencyKey: string) {
  if (!idempotencyKey || idempotencyKey.length > 200) throw new Error('Import idempotency key is required');
  const sha256 = createHash('sha256').update(csv).digest('hex');
  return getDb().transaction(async (tx) => {
    const rows = await validateRows(tx, companyId, actorRole, previewEmployeeCsv(csv));
    await tx.insert(employeeImports).values({ companyId, actorUserId, idempotencyKey, sha256, rows }).onConflictDoNothing({ target: [employeeImports.companyId, employeeImports.idempotencyKey] });
    const [batch] = await tx.select().from(employeeImports).where(and(eq(employeeImports.companyId, companyId), eq(employeeImports.idempotencyKey, idempotencyKey)));
    if (batch.sha256 !== sha256) throw new ConflictError('Import key already identifies different CSV content');
    return batch;
  });
}
export async function applyImport(companyId: string, actorUserId: string, actorRole: Role, batchId: string) {
  return getDb().transaction(async (tx) => {
    const [batch] = await tx.select().from(employeeImports).where(and(eq(employeeImports.id, batchId), eq(employeeImports.companyId, companyId))).for('update');
    if (!batch) throw new NotFoundError('Import not found');
    if (batch.appliedAt) return { ...batch, replayed: true };
    if (!batch.rows.length || batch.rows.some((r) => r.errors.length)) throw new Error('Fix preview errors before applying the import');
    const rows = await validateRows(tx, companyId, actorRole, batch.rows);
    if (rows.some((r) => r.errors.length)) throw new ConflictError('Directory changed since preview; preview again with a new key');
    for (const row of rows) {
      const [email, name, role, department, site, group] = row.values;
      const refs: (string | null)[] = [];
      for (const [table, value] of [[departments, department], [sites, site], [groups, group]] as const) {
        const [ref] = value ? await tx.select({ id: table.id }).from(table).where(and(eq(table.companyId, companyId), eq(table.name, value), eq(table.active, true))).orderBy(asc(table.id)).for('share') : [];
        if (value && !ref) throw new ConflictError('Directory changed since preview');
        refs.push(ref?.id ?? null);
      }
      const [user] = await tx.insert(users).values({ email, name, active: false, passwordHash: await hashPassword(randomUUID() + randomUUID()) }).returning();
      await tx.insert(memberships).values({ companyId, userId: user.id, role: role as Role, active: false, departmentId: refs[0], siteId: refs[1], groupId: refs[2] });
      await tx.insert(peopleAudit).values({ companyId, actorUserId, targetUserId: user.id, action: AWAITING_INVITATION, details: { batchId } });
      await inviteInTransaction(tx, companyId, actorUserId, email, role as Role, `import:${batch.id}:${row.row}`);
    }
    const [applied] = await tx.update(employeeImports).set({ appliedAt: new Date() }).where(eq(employeeImports.id, batch.id)).returning();
    await tx.insert(peopleAudit).values({ companyId, actorUserId, action: 'employees.imported', details: { batchId, count: rows.length, sha256: batch.sha256 } });
    return { ...applied, replayed: false };
  });
}
