import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assets, changeApprovals, changeAssets, changeAudit, changeServices, changeTemplates, changes, memberships, peopleAudit, services, users } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, NotFoundError, optionalDate, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';
import { assertActiveStaff } from '../people/staff.ts';
const staff: Role[] = ['admin', 'it_manager', 'technician'];
const required = (v: unknown, field: string) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${field} is required`); return v.trim(); };
export function validateChangePlans(input: { risk: unknown; implementationPlan: unknown; testPlan: unknown; rollbackPlan: unknown }) { const risk = Number(input.risk); if (!Number.isInteger(risk) || risk < 1 || risk > 5) throw new Error('Risk must be an integer from 1 to 5'); return { risk, implementationPlan: required(input.implementationPlan, 'Implementation plan'), testPlan: required(input.testPlan, 'Test plan'), rollbackPlan: required(input.rollbackPlan, 'Rollback plan') }; }
export function canTransitionChange(from: string, to: string, approval: string) { if (to === 'pending_approval' && from === 'draft') return true; if (to === 'approved' && from === 'pending_approval' && approval === 'approved') return true; if (to === 'scheduled' && from === 'approved') return true; if (to === 'implementing' && from === 'scheduled') return true; if (['completed','failed','rolled_back'].includes(to) && from === 'implementing') return true; if (to === 'cancelled' && !['completed', 'failed','rolled_back'].includes(from)) return true; return false; }
const closedStatuses = ['completed', 'failed', 'rolled_back', 'cancelled'];
const materialKeys = ['risk', 'implementationPlan', 'testPlan', 'rollbackPlan', 'title', 'description', 'type', 'ownerId','scheduledStart','scheduledEnd','services','assets'] as const;
async function changeFor(tx: DatabaseExecutor, companyId: string, changeId: string) { const row = (await tx.select().from(changes).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId))).for('update'))[0]; if (!row) throw new NotFoundError('Change not found'); return row; }
async function activeMember(tx: DatabaseExecutor, companyId: string, userId: string) { const row = (await tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))))[0]; if (!row) throw new Error('User is not active in this company'); return row; }
export async function listChanges(companyId: string, actorUserId: string, actorRole: Role) { const db=getDb();const rows=await db.select().from(changes).where(and(eq(changes.companyId, companyId), staff.includes(actorRole) ? undefined : eq(changes.requesterId, actorUserId))).orderBy(asc(changes.createdAt));return Promise.all(rows.map(async change=>({ ...change, services:(await db.select({id:services.id,name:services.name}).from(changeServices).innerJoin(services,eq(services.id,changeServices.serviceId)).where(eq(changeServices.changeId,change.id))),assets:(await db.select({id:assets.id,assetTag:assets.assetTag,name:assets.name}).from(changeAssets).innerJoin(assets,eq(assets.id,changeAssets.assetId)).where(eq(changeAssets.changeId,change.id))) }))); }
export async function listChangeTemplates(companyId: string, actorRole: Role) { if (!staff.includes(actorRole)) return []; return getDb().select().from(changeTemplates).where(and(eq(changeTemplates.companyId, companyId), eq(changeTemplates.active, true))).orderBy(asc(changeTemplates.name)); }
export async function getChange(companyId:string,actorUserId:string,actorRole:Role,changeId:string){const [change]=(await listChanges(companyId,actorUserId,actorRole)).filter(row=>row.id===changeId);if(!change)throw new NotFoundError('Change not found');return change;}
export async function createTemplate(companyId: string, actorRole: Role, input: Record<string, unknown>) { if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage changes'); const plans = validateChangePlans({ risk: input.risk, implementationPlan: input.implementationPlan, testPlan: input.testPlan, rollbackPlan: input.rollbackPlan }); const type = enumValue(input.type, changes.type.enumValues); return getDb().insert(changeTemplates).values({ companyId, name: required(input.name, 'Template name'), type, ...plans }).returning(); }
export async function createChange(companyId: string, actorUserId: string, actorRole: Role, input: Record<string, unknown>) {
  if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage changes');
  return getDb().transaction(async (tx) => {
    const templateId=optionalString(input.templateId); const template=templateId?(await tx.select().from(changeTemplates).where(and(eq(changeTemplates.id,templateId),eq(changeTemplates.companyId,companyId),eq(changeTemplates.active,true))))[0]:null;
    if(templateId&&!template)throw new NotFoundError('Change template not found');
    const plans=validateChangePlans({risk:input.risk??template?.risk,implementationPlan:input.implementationPlan??template?.implementationPlan,testPlan:input.testPlan??template?.testPlan,rollbackPlan:input.rollbackPlan??template?.rollbackPlan});
    const type=enumValue(input.type??template?.type??'normal',changes.type.enumValues);const ownerId=optionalString(input.ownerId);if(ownerId)await assertActiveStaff(tx,companyId,ownerId,'Change owner');
    const number=required(input.number,'Change number');
    const [change]=await tx.insert(changes).values({companyId,number,title:required(input.title,'Change title'),description:required(input.description,'Change description'),requesterId:actorUserId,ownerId:ownerId??actorUserId,templateId,type,...plans,scheduledStart:optionalDate(input.scheduledStart)??null,scheduledEnd:optionalDate(input.scheduledEnd)??null}).returning();
    const serviceIds=idList(input.services??[],'services'),assetIds=idList(input.assets??[],'assets');
    if(serviceIds.length){const valid=await tx.select({id:services.id}).from(services).where(and(eq(services.companyId,companyId),inArray(services.id,serviceIds)));if(valid.length!==serviceIds.length)throw new Error('One or more services are outside this company');await tx.insert(changeServices).values(serviceIds.map(serviceId=>({changeId:change.id,serviceId})));}
    if(assetIds.length){const valid=await tx.select({id:assets.id}).from(assets).where(and(eq(assets.companyId,companyId),inArray(assets.id,assetIds)));if(valid.length!==assetIds.length)throw new Error('One or more assets are outside this company');await tx.insert(changeAssets).values(assetIds.map(assetId=>({changeId:change.id,assetId})));}
    await tx.insert(changeAudit).values({companyId,changeId:change.id,actorUserId,action:'change.created',details:{services:serviceIds,assets:assetIds,ownerEvidenceRecorded:true}});
    if (ownerId && change.ownerId) await tx.insert(peopleAudit).values({
      companyId, actorUserId, targetUserId: change.ownerId, action: 'change.owner_verified', details: { changeId: change.id },
    });
    return change;
  });
}
export async function approveChange(companyId: string, actorUserId: string, actorRole: Role, changeId: string, decision: 'approved' | 'rejected', version: number, comment?: string, idempotencyKey?: string) {
    if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only managers may approve changes'); if (decision !== 'approved' && decision !== 'rejected') throw new Error('Invalid change decision'); if (!Number.isInteger(version)) throw new Error('Change version is required');
  return getDb().transaction(async (tx) => {
    const change = await changeFor(tx, companyId, changeId); await activeMember(tx, companyId, actorUserId).catch(() => { throw new Error('Approver is not active in this company'); });
    if (idempotencyKey) { const old = (await tx.select().from(changeApprovals).where(and(eq(changeApprovals.changeId, changeId), eq(changeApprovals.approverId, actorUserId), eq(changeApprovals.idempotencyKey, idempotencyKey))))[0]; if (old) return old; }
    if (change.status !== 'pending_approval') throw new ConflictError('Change is not awaiting approval');
    if (change.type === 'emergency' && actorRole !== 'admin') throw new ForbiddenError('Emergency changes require an administrator approval');
    if (change.version !== version) throw new ConflictError('Stale change approval; reload before deciding');
    if (actorUserId === change.requesterId || actorUserId === change.ownerId) throw new ForbiddenError('Change requesters and owners cannot approve their own change');
    const [updated] = await tx.update(changes).set({ status: decision === 'approved' ? 'approved' : 'draft', version: decision === 'rejected' ? change.version + 1 : change.version, approvalVersion: null, updatedAt: new Date() }).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId), eq(changes.status, 'pending_approval'), eq(changes.version, version))).returning();
    if (!updated) throw new ConflictError('Change is not awaiting approval');
    const [approval] = await tx.insert(changeApprovals).values({ companyId, changeId, approverId: actorUserId, state: decision, version, comment: comment ?? null, decisionAt: new Date(), idempotencyKey }).returning();     await tx.insert(changeAudit).values({ companyId, changeId, actorUserId, action: `change.${decision}`, details: { version } }); return approval;
  });
}
export async function updateChange(companyId: string, actorUserId: string, actorRole: Role, changeId: string, body: Record<string, unknown>) { if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage changes'); if (!Number.isInteger(body.version)) throw new Error('Change version is required'); const input = changePatch(body); return getDb().transaction(async (tx) => {
    const current = await changeFor(tx, companyId, changeId);
    if (current.version !== body.version) throw new ConflictError('Change was changed by someone else; reload before retrying');
    if (input.status && input.status !== current.status && !canTransitionChange(current.status, input.status, current.status === 'pending_approval' ? 'pending' : 'approved')) throw new Error('Invalid change transition');
    if (input.status === 'completed' && current.type === 'emergency' && !current.emergencyReviewedAt && input.emergencyReviewed !== true) throw new Error('Emergency changes require post-implementation review before completion');
    if (['failed','rolled_back'].includes(input.status ?? '') && !(input.outcome ?? current.outcome)?.trim()) throw new Error('A documented outcome is required for failed or rolled-back changes');
    const plans = validateChangePlans({ risk: input.risk ?? current.risk, implementationPlan: input.implementationPlan ?? current.implementationPlan, testPlan: input.testPlan ?? current.testPlan, rollbackPlan: input.rollbackPlan ?? current.rollbackPlan });
    const existingServices = (await tx.select({ id: changeServices.serviceId }).from(changeServices).where(eq(changeServices.changeId, changeId))).map((r) => r.id).sort();
    const existingAssets = (await tx.select({ id: changeAssets.assetId }).from(changeAssets).where(eq(changeAssets.changeId, changeId))).map((r) => r.id).sort();
    const material = materialKeys.some((key) => key !== 'services' && key !== 'assets' && input[key] !== undefined && input[key] !== current[key]) || (input.services && JSON.stringify([...input.services].sort()) !== JSON.stringify(existingServices)) || (input.assets && JSON.stringify([...input.assets].sort()) !== JSON.stringify(existingAssets));
    if (material && closedStatuses.includes(current.status)) throw new Error('Closed changes cannot be edited');
    const reassignedOwner = input.ownerId && input.ownerId !== current.ownerId ? input.ownerId : undefined;
    if (reassignedOwner) await assertActiveStaff(tx, companyId, reassignedOwner, 'Change owner');
    // A material edit after drafting sends the change back for approval; any earlier decision no longer applies.
    const reapprove = material && current.status !== 'draft'; const resubmit = current.status === 'draft' && input.status === 'pending_approval';
    const startsApproval = reapprove || resubmit;
    const version = current.version + 1;
    const status = reapprove ? 'pending_approval' : input.status ?? current.status;
    // Keep the queue version stable across edits that do not restart approval.
    const approvalVersion = status !== 'pending_approval' ? null
      : startsApproval ? version : current.approvalVersion ?? current.version;
    const { emergencyReviewed, services: serviceIds, assets: assetIds, ...fields } = input;
    if (emergencyReviewed && current.type !== 'emergency') throw new Error('Post-implementation review is only for emergency changes');
    if (emergencyReviewed && !['implementing','failed','rolled_back'].includes(current.status)) throw new Error('Post-implementation review is only allowed after implementation begins');
    if (emergencyReviewed && actorRole !== 'admin' && actorRole !== 'it_manager') throw new ForbiddenError('Only a manager may record the emergency review');
    const [updated] = await tx.update(changes).set({
      ...fields, emergencyReviewedAt: emergencyReviewed ? new Date() : undefined, ...plans,
      version, status, approvalVersion, updatedAt: new Date(),
    }).where(and(eq(changes.id, changeId), eq(changes.companyId, companyId), eq(changes.version, Number(body.version)))).returning();
    if (!updated) throw new ConflictError('Change was changed by someone else; reload before retrying');
    if (serviceIds) {
      const valid = serviceIds.length ? await tx.select({ id: services.id }).from(services).where(and(eq(services.companyId, companyId), inArray(services.id, serviceIds))) : [];
      if (valid.length !== serviceIds.length) throw new Error('One or more services are outside this company');
      await tx.delete(changeServices).where(eq(changeServices.changeId, changeId));
      if (serviceIds.length) await tx.insert(changeServices).values(serviceIds.map((serviceId) => ({ changeId, serviceId })));
    }
    if (assetIds) {
      const valid = assetIds.length ? await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.companyId, companyId), inArray(assets.id, assetIds))) : [];
      if (valid.length !== assetIds.length) throw new Error('One or more assets are outside this company');
      await tx.delete(changeAssets).where(eq(changeAssets.changeId, changeId));
      if (assetIds.length) await tx.insert(changeAssets).values(assetIds.map((assetId) => ({ changeId, assetId })));
    }
    if (startsApproval) {
      const approvers=await tx.select({userId:memberships.userId,email:users.email}).from(memberships).innerJoin(users,eq(users.id,memberships.userId)).where(and(eq(memberships.companyId,companyId),eq(memberships.active,true),eq(users.active,true),inArray(memberships.role,updated.type==='emergency'?['admin']:['admin','it_manager'])));
      for(const approver of approvers)if(approver.userId!==updated.requesterId&&approver.userId!==updated.ownerId)await queueMail(tx,companyId,'change_approval',`change-approval:${updated.id}:${updated.version}:${approver.userId}`,{
        email: approver.email, subject: `Approval required for ${updated.number}`,
        preview: 'A service change is ready for your review.',
        text: `Review change ${updated.number}: ${updated.title}.`,
        actionUrl: `${publicOrigin()}/changes#change-list-heading`, actionLabel: 'Open change approvals',
      });
    }
    if (material) await tx.update(changeApprovals).set({ state: 'invalidated' }).where(and(eq(changeApprovals.changeId, changeId), inArray(changeApprovals.state, ['pending', 'approved'])));
    await tx.insert(changeAudit).values({ companyId, changeId, actorUserId, action: material ? 'change.material_edit' : 'change.updated', details: input });
    if (reassignedOwner && updated.ownerId) await tx.insert(peopleAudit).values({
      companyId, actorUserId, targetUserId: updated.ownerId, action: 'change.owner_verified', details: { changeId },
    });
    return updated;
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
    emergencyReviewed: input.emergencyReviewed === true,
    services: input.services === undefined ? undefined : idList(input.services, 'services'),
    assets: input.assets === undefined ? undefined : idList(input.assets, 'assets'),
  };
}
function idList(value: unknown, field: string): string[] { if(!Array.isArray(value)||value.some((id)=>typeof id!=='string'))throw new Error(`${field} must be an array of IDs`); return [...new Set(value as string[])]; }
