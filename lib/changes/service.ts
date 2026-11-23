import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { changeApprovals, changeAudit, changeTemplates, changes, memberships, users } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, optionalDate, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
const staff: Role[] = ['admin', 'it_manager', 'technician'];
const required = (v: unknown, field: string) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${field} is required`); return v.trim(); };
export function validateChangePlans(input: { risk: unknown; implementationPlan: unknown; testPlan: unknown; rollbackPlan: unknown }) { const risk = Number(input.risk); if (!Number.isInteger(risk) || risk < 1 || risk > 5) throw new Error('Risk must be an integer from 1 to 5'); return { risk, implementationPlan: required(input.implementationPlan, 'Implementation plan'), testPlan: required(input.testPlan, 'Test plan'), rollbackPlan: required(input.rollbackPlan, 'Rollback plan') }; }
export function canTransitionChange(from: string, to: string, approval: string) { if (to === 'pending_approval' && from === 'draft') return true; if (to === 'approved' && from === 'pending_approval' && approval === 'approved') return true; if (to === 'scheduled' && from === 'approved') return true; if (to === 'implementing' && from === 'scheduled') return true; if (to === 'completed' && from === 'implementing') return true; if (to === 'cancelled' && !['completed', 'failed'].includes(from)) return true; return false; }
const closedStatuses = ['completed', 'failed', 'cancelled'];
const materialKeys = ['risk', 'implementationPlan', 'testPlan', 'rollbackPlan', 'title', 'description', 'type', 'ownerId'] as const;
async function changeFor(tx: DatabaseExecutor, companyId: string, changeId: string) { const row = (await tx.select().from(changes).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId))).for('update'))[0]; if (!row) throw new Error('Change not found'); return row; }
async function activeMember(tx: DatabaseExecutor, companyId: string, userId: string) { const row = (await tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))))[0]; if (!row) throw new Error('User is not active in this company'); return row; }
export async function listChanges(companyId: string, actorUserId: string, actorRole: Role) { return getDb().select().from(changes).where(and(eq(changes.companyId, companyId), staff.includes(actorRole) ? undefined : eq(changes.requesterId, actorUserId))).orderBy(asc(changes.createdAt)); }
export async function createTemplate(companyId: string, actorRole: Role, input: Record<string, unknown>) { if (!staff.includes(actorRole)) throw new Error('Only IT staff may manage changes'); const plans = validateChangePlans({ risk: input.risk, implementationPlan: input.implementationPlan, testPlan: input.testPlan, rollbackPlan: input.rollbackPlan }); const type = enumValue(input.type, changes.type.enumValues); return getDb().insert(changeTemplates).values({ companyId, name: required(input.name, 'Template name'), type, ...plans }).returning(); }
export async function createChange(companyId: string, actorUserId: string, actorRole: Role, input: Record<string, unknown>) { if (!staff.includes(actorRole)) throw new Error('Only IT staff may manage changes'); const plans = validateChangePlans({ risk: input.risk, implementationPlan: input.implementationPlan, testPlan: input.testPlan, rollbackPlan: input.rollbackPlan }); const type = enumValue(input.type, changes.type.enumValues); if (input.type === 'emergency' && actorRole === 'requester') throw new Error('Emergency changes require IT staff'); return getDb().transaction(async (tx) => { const number = required(input.number, 'Change number'); const ownerId = optionalString(input.ownerId); if (ownerId) await activeMember(tx, companyId, ownerId); const [change] = await tx.insert(changes).values({ companyId, number, title: required(input.title, 'Change title'), description: required(input.description, 'Change description'), requesterId: actorUserId, ownerId: optionalString(input.ownerId) ?? actorUserId, templateId: optionalString(input.templateId) ?? null, type, ...plans, scheduledStart: optionalDate(input.scheduledStart) ?? null, scheduledEnd: optionalDate(input.scheduledEnd) ?? null }).returning(); await tx.insert(changeAudit).values({ companyId, changeId: change.id, actorUserId, action: 'change.created', details: {} }); return change; }); }
export async function approveChange(companyId: string, actorUserId: string, actorRole: Role, changeId: string, decision: 'approved' | 'rejected', version: number, comment?: string, idempotencyKey?: string) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new Error('Only managers may approve changes'); if (decision !== 'approved' && decision !== 'rejected') throw new Error('Invalid change decision'); if (!Number.isInteger(version)) throw new Error('Change version is required');
  return getDb().transaction(async (tx) => {
    const change = await changeFor(tx, companyId, changeId); await activeMember(tx, companyId, actorUserId).catch(() => { throw new Error('Approver is not active in this company'); });
    if (idempotencyKey) { const old = (await tx.select().from(changeApprovals).where(and(eq(changeApprovals.changeId, changeId), eq(changeApprovals.approverId, actorUserId), eq(changeApprovals.idempotencyKey, idempotencyKey))))[0]; if (old) return old; }
    if (change.status !== 'pending_approval') throw new ConflictError('Change is not awaiting approval');
    if (change.version !== version) throw new ConflictError('Stale change approval; reload before deciding');
    if (actorUserId === change.requesterId || actorUserId === change.ownerId) throw new ForbiddenError('Change requesters and owners cannot approve their own change');
    const [updated] = await tx.update(changes).set({ status: decision === 'approved' ? 'approved' : 'draft', version: decision === 'rejected' ? change.version + 1 : change.version, updatedAt: new Date() }).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId), eq(changes.status, 'pending_approval'), eq(changes.version, version))).returning();
    if (!updated) throw new ConflictError('Change is not awaiting approval');
    const [approval] = await tx.insert(changeApprovals).values({ companyId, changeId, approverId: actorUserId, state: decision, version, comment: comment ?? null, decisionAt: new Date(), idempotencyKey }).returning();     await tx.insert(changeAudit).values({ companyId, changeId, actorUserId, action: `change.${decision}`, details: { version } }); return approval;
  });
}
export async function updateChange(companyId: string, actorUserId: string, actorRole: Role, changeId: string, body: Record<string, unknown>) { if (!staff.includes(actorRole)) throw new Error('Only IT staff may manage changes'); const input = changePatch(body); return getDb().transaction(async (tx) => {
    const current = await changeFor(tx, companyId, changeId);
    if (input.status && input.status !== current.status && !canTransitionChange(current.status, input.status, current.status === 'pending_approval' ? 'pending' : 'approved')) throw new Error('Invalid change transition');
    const plans = validateChangePlans({ risk: input.risk ?? current.risk, implementationPlan: input.implementationPlan ?? current.implementationPlan, testPlan: input.testPlan ?? current.testPlan, rollbackPlan: input.rollbackPlan ?? current.rollbackPlan });
    const material = materialKeys.some((key) => input[key] !== undefined && input[key] !== current[key]);
    if (material && closedStatuses.includes(current.status)) throw new Error('Closed changes cannot be edited');
    if (input.ownerId && input.ownerId !== current.ownerId) await activeMember(tx, companyId, input.ownerId);
    // A material edit after drafting sends the change back for approval; any earlier decision no longer applies.
    const reapprove = material && current.status !== 'draft'; const resubmit = current.status === 'draft' && input.status === 'pending_approval';
    const [updated] = await tx.update(changes).set({ ...input, ...plans, version: material || resubmit ? current.version + 1 : current.version, status: reapprove ? 'pending_approval' : input.status ?? current.status, updatedAt: new Date() }).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId))).returning();
    if (material) await tx.update(changeApprovals).set({ state: 'invalidated' }).where(and(eq(changeApprovals.changeId, changeId), inArray(changeApprovals.state, ['pending', 'approved'])));     await tx.insert(changeAudit).values({ companyId, changeId, actorUserId, action: material ? 'change.material_edit' : 'change.updated', details: input }); return updated;
  });
}

function changePatch(input: Record<string, unknown>) {
  return {
    number: input.number === undefined ? undefined : required(input.number, 'Change number'),
    title: input.title === undefined ? undefined : required(input.title, 'Change title'),
    description: input.description === undefined ? undefined : required(input.description, 'Change description'),
    risk: input.risk === undefined ? undefined : Number(input.risk),
    implementationPlan: input.implementationPlan === undefined ? undefined : required(input.implementationPlan, 'Implementation plan'),
    testPlan: input.testPlan === undefined ? undefined : required(input.testPlan, 'Test plan'),
    rollbackPlan: input.rollbackPlan === undefined ? undefined : required(input.rollbackPlan, 'Rollback plan'),
    status: input.status === undefined ? undefined : enumValue(input.status, changes.status.enumValues),
    type: input.type === undefined ? undefined : enumValue(input.type, changes.type.enumValues),
    ownerId: optionalString(input.ownerId),
    templateId: optionalString(input.templateId),
    scheduledStart: optionalDate(input.scheduledStart),
    scheduledEnd: optionalDate(input.scheduledEnd),
    outcome: optionalString(input.outcome),
  };
}
