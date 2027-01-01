import { and, asc, eq, exists, inArray, or } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { catalogApprovals, catalogAudit, catalogForms, catalogRequests, catalogTasks, memberships, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { publicOrigin, queueMail } from '../jobs/queue.ts';
import { ConflictError, ForbiddenError, NotFoundError } from '../validation.ts';

export type CatalogItemType = 'laptop' | 'software' | 'starter' | 'leaver';
export type ApprovalStage = 'manager' | 'service_owner';
export type ApprovalDecision = 'approved' | 'rejected';
const staffRoles: Role[] = ['admin', 'it_manager', 'technician'];
const approverRoles: Role[] = ['admin', 'it_manager', 'technician', 'approver'];
const checklists: Record<CatalogItemType, string[]> = { laptop: ['Prepare laptop', 'Record handover'], software: ['Confirm license availability', 'Record access completion'], starter: ['Prepare equipment', 'Confirm starter checklist'], leaver: ['Record access removal', 'Record equipment return'] };

const defaultForms: Record<CatalogItemType, { title: string; schema: Record<string, unknown> }> = {
  laptop: { title: 'Laptop request', schema: { fields: [{ name: 'model', label: 'Preferred model', type: 'string', required: true, maxLength: 120 }, { name: 'startDate', label: 'Needed by', type: 'date', required: true }, { name: 'reason', label: 'Business reason', type: 'string', required: true, maxLength: 1000 }] } },
  software: { title: 'Software access request', schema: { fields: [{ name: 'software', label: 'Software', type: 'string', required: true, maxLength: 160 }, { name: 'licenseType', label: 'License type', type: 'string', required: true, maxLength: 80 }, { name: 'reason', label: 'Business reason', type: 'string', required: true, maxLength: 1000 }] } },
  starter: { title: 'Starter request', schema: { fields: [{ name: 'startDate', label: 'Start date', type: 'date', required: true }, { name: 'role', label: 'Role', type: 'string', required: true, maxLength: 160 }, { name: 'equipment', label: 'Equipment needed', type: 'string', required: true, maxLength: 500 }] } },
  leaver: { title: 'Leaver request', schema: { fields: [{ name: 'lastDay', label: 'Last working day', type: 'date', required: true }, { name: 'manager', label: 'Manager', type: 'string', required: true, maxLength: 160 }, { name: 'returnItems', label: 'Items to return', type: 'string', required: true, maxLength: 500 }] } },
};

function cleanText(value: unknown, field: string, max = 1000) { if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} is required`); return value.trim(); }
function isStaff(role: Role) { return staffRoles.includes(role); }
async function findActiveUser(tx: DatabaseExecutor, companyId: string, userId: string) {
  const [row] = await tx.select({ user: users, membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true)));
  return row;
}
async function activeUser(tx: DatabaseExecutor, companyId: string, userId: string) {
  const row = await findActiveUser(tx, companyId, userId);
  if (!row) throw new Error('User is not active in this company');
  return row;
}
async function companyRequest(tx: DatabaseExecutor, companyId: string, requestId: string, lock = false) {
  const query = tx.select().from(catalogRequests).where(and(eq(catalogRequests.id, requestId), eq(catalogRequests.companyId, companyId)));
  const request = (await (lock ? query.for('update') : query))[0];
  if (!request) throw new NotFoundError('Catalog request not found');
  return request;
}
async function audit(tx: DatabaseExecutor, companyId: string, requestId: string, actorUserId: string, action: string, details: Record<string, unknown> = {}) { await tx.insert(catalogAudit).values({ companyId, requestId, actorUserId, action, details }); }

/** Two people can open an empty catalog at once; the second one uses the form the first one added. */
async function addDefaultForm(tx: DatabaseExecutor, companyId: string, itemType: CatalogItemType) {
  const { title, schema } = defaultForms[itemType];
  const [added] = await tx.insert(catalogForms).values({ companyId, itemType, version: 1, title, schema }).onConflictDoNothing().returning();
  return added ?? (await tx.select().from(catalogForms).where(and(eq(catalogForms.companyId, companyId), eq(catalogForms.itemType, itemType), eq(catalogForms.version, 1))))[0];
}

export async function ensureDefaultCatalogForms(companyId: string) {
  return getDb().transaction(async (tx) => {
    const existing = await tx.select().from(catalogForms).where(eq(catalogForms.companyId, companyId));
    const byType = new Map(existing.map((form) => [form.itemType, form]));
    for (const itemType of Object.keys(defaultForms) as CatalogItemType[]) {
      if (!byType.has(itemType)) {
        byType.set(itemType, await addDefaultForm(tx, companyId, itemType));
      }
    }
    return [...byType.values()].sort((a, b) => a.itemType.localeCompare(b.itemType));
  });
}

export async function listCatalogForms(companyId: string) { return ensureDefaultCatalogForms(companyId); }

export function validateCatalogFormData(form: { schema?: { fields?: Array<{ name: string; label?: string; required?: boolean; maxLength?: number; type?: string }> } }, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Form data must be an object');
  const data = input as Record<string, unknown>;
  const fields = Array.isArray(form.schema?.fields) ? form.schema.fields : [];
  for (const field of fields) {
    const value = data[field.name];
    if (field.required && (value === undefined || value === null || typeof value === 'string' && !value.trim())) throw new Error(`${field.label ?? field.name} is required`);
    if (value !== undefined && typeof value !== 'string') throw new Error(`${field.label ?? field.name} must be text`);
    if (field.type === 'date' && typeof value === 'string' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw new Error(`${field.label ?? field.name} must be a valid date`);
    if (typeof value === 'string' && value.length > (field.maxLength ?? 1000)) throw new Error(`${field.label ?? field.name} is too long`);
  }
  const allowed = new Set(fields.map((field) => field.name));
  for (const key of Object.keys(data)) if (!allowed.has(key)) throw new Error(`Unknown form field: ${key}`);
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
}

async function findApprover(tx: DatabaseExecutor, companyId: string, roles: Role[], exclude: string, used: string[] = [], preferred?: string | null, preferredAnyRole = false, lastResort?: string) {
  const rows = await tx.select({ user: users, membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.active, true), eq(users.active, true))).orderBy(asc(users.id));
  const eligible = (candidate: typeof rows[number]) => roles.includes(candidate.membership.role) && candidate.user.id !== exclude && !used.includes(candidate.user.id);
  const preferredEligible = (candidate: typeof rows[number]) => candidate.user.id === preferred && candidate.user.id !== exclude && !used.includes(candidate.user.id) && (preferredAnyRole || roles.includes(candidate.membership.role));
  const ordinaryCandidate = (candidate: typeof rows[number]) => candidate.user.id !== lastResort && eligible(candidate);
  const row = rows.find(preferredEligible)
    ?? rows.find((candidate) => ordinaryCandidate(candidate) && ['admin', 'it_manager'].includes(candidate.membership.role))
    ?? rows.find(ordinaryCandidate)
    ?? rows.find((candidate) => candidate.user.id === lastResort && eligible(candidate));
  return row?.user.id ?? null;
}

async function chooseApprover(...args: Parameters<typeof findApprover>) {
  const approverId = await findApprover(...args);
  if (!approverId) throw new Error('No active approver is available for this company');
  return approverId;
}

async function requireConfiguredOwner(tx: DatabaseExecutor, companyId: string, ownerId: string | null | undefined, excluded: string[]) {
  if (ownerId && !excluded.includes(ownerId)) {
    const owner = await findActiveUser(tx, companyId, ownerId);
    if (owner && approverRoles.includes(owner.membership.role)) return ownerId;
  }
  throw new ConflictError('Configure an active, independent service owner for this form');
}

export async function createCatalogRequest(companyId: string, actorUserId: string, actorRole: Role, itemType: CatalogItemType, formData: unknown) {
  if (!(Object.keys(defaultForms) as string[]).includes(itemType)) throw new Error('Invalid catalog item');
  return getDb().transaction(async (tx) => {
    const requester = await activeUser(tx, companyId, actorUserId);
    let forms = await tx.select().from(catalogForms).where(and(eq(catalogForms.companyId, companyId), eq(catalogForms.itemType, itemType), eq(catalogForms.active, true))).orderBy(asc(catalogForms.version)).for('share');
    if (!forms.length) {
      forms = [await addDefaultForm(tx, companyId, itemType)];
    }
    const form = forms.at(-1);
    if (!form) throw new Error('Catalog form is unavailable');
    const data = validateCatalogFormData(form, formData);
    const requiredOwner = form.requiresConfiguredOwner
      ? await requireConfiguredOwner(tx, companyId, form.serviceOwnerId, [actorUserId])
      : null;
    const managerId = await chooseApprover(tx, companyId, approverRoles, actorUserId,
      requiredOwner ? [requiredOwner] : [], requester.membership.managerId, true);
    const ownerId = requiredOwner ?? await chooseApprover(tx, companyId, approverRoles, actorUserId, [managerId], form.serviceOwnerId);
    const [request] = await tx.insert(catalogRequests).values({ companyId, formId: form.id, requesterId: actorUserId, itemType, formVersion: form.version, formData: data }).returning();
    await tx.insert(catalogApprovals).values([{ requestId: request.id, companyId, stage: 'manager', approverId: managerId }, { requestId: request.id, companyId, stage: 'service_owner', approverId: ownerId }]);
    await queueApproval(tx, request, managerId, 'manager');
    await audit(tx, companyId, request.id, actorUserId, 'catalog.request_created', { itemType, formVersion: form.version });
    return request;
  });
}

export async function listCatalogRequests(companyId: string, actorUserId: string, actorRole: Role) {
  const rows = await getDb().select().from(catalogRequests).where(and(eq(catalogRequests.companyId, companyId), isStaff(actorRole) ? undefined : or(eq(catalogRequests.requesterId, actorUserId), exists(getDb().select({ id: catalogApprovals.id }).from(catalogApprovals).where(and(eq(catalogApprovals.requestId, catalogRequests.id), eq(catalogApprovals.approverId, actorUserId))))))).orderBy(asc(catalogRequests.createdAt));
  return rows;
}

export async function getCatalogRequest(companyId: string, actorUserId: string, actorRole: Role, requestId: string) {
  const request = await companyRequest(getDb(), companyId, requestId);
  if (!isStaff(actorRole) && request.requesterId !== actorUserId) { const [assigned] = await getDb().select().from(catalogApprovals).where(and(eq(catalogApprovals.requestId, requestId), eq(catalogApprovals.approverId, actorUserId))); if (!assigned) throw new NotFoundError('Catalog request not found'); }
  const [approvals, tasks, history] = await Promise.all([
    getDb().select().from(catalogApprovals).where(eq(catalogApprovals.requestId, requestId)).orderBy(asc(catalogApprovals.createdAt)),
    getDb().select().from(catalogTasks).where(eq(catalogTasks.requestId, requestId)).orderBy(asc(catalogTasks.createdAt)),
    getDb().select().from(catalogAudit).where(and(eq(catalogAudit.companyId, companyId), eq(catalogAudit.requestId, requestId))).orderBy(asc(catalogAudit.createdAt)),
  ]);
  const personIds = [...new Set([...approvals.flatMap(({ approverId, decisionBy }) => [approverId, decisionBy]), ...history.map(({ actorUserId }) => actorUserId)].filter((id): id is string => !!id))];
  const people = personIds.length ? await getDb().select({ id: users.id, name: users.name, active: users.active, membershipActive: memberships.active }).from(users).innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.companyId, companyId))).where(and(eq(memberships.companyId, companyId), inArray(users.id, personIds))) : [];
  const names = new Map(people.map((person) => [person.id, `${person.name}${person.active && person.membershipActive ? '' : ' (inactive)'}`]));
  const namedApprovals = approvals.map((approval) => ({ ...approval, approverName: approval.approverId ? names.get(approval.approverId) ?? 'Unknown user' : 'Unassigned', ...(approval.decisionBy && approval.decisionBy !== approval.approverId ? { decisionByName: names.get(approval.decisionBy) ?? 'Unknown user' } : {}) }));
  const namedHistory = history.map((entry) => ({ ...entry, actorName: names.get(entry.actorUserId) ?? 'Unknown user' }));
  return { request, approvals: namedApprovals, tasks: isStaff(actorRole) ? tasks : tasks.filter((task) => task.status === 'completed'), history: isStaff(actorRole) ? namedHistory : namedHistory.map(({ id, action, createdAt, actorName }) => ({ id, action, createdAt, actorName })) };
}

export async function decideCatalogApproval(companyId: string, actorUserId: string, actorRole: Role, requestId: string, stage: ApprovalStage, decision: ApprovalDecision, revision: number, comment?: string, idempotencyKey?: string) {
  if (!['manager', 'service_owner'].includes(stage) || !['approved', 'rejected'].includes(decision)) throw new Error('Invalid approval decision');
  if (!Number.isInteger(revision)) throw new Error('Request revision is required');
  return getDb().transaction(async (tx) => {
    const request = await companyRequest(tx, companyId, requestId, true); const actor = await activeUser(tx, companyId, actorUserId);
    if (request.requesterId === actorUserId) throw new Error('Requesters cannot approve their own requests');
    if (idempotencyKey) { const existing = (await tx.select().from(catalogApprovals).where(and(eq(catalogApprovals.requestId, requestId), eq(catalogApprovals.stage, stage), eq(catalogApprovals.decisionBy, actorUserId), eq(catalogApprovals.idempotencyKey, idempotencyKey))))[0]; if (existing) return existing; }
    if (request.status !== 'pending_approval') throw new ConflictError('Request is not awaiting approval');
    if (request.revision !== revision) throw new ConflictError('Request was changed; reload before deciding');
    const steps = await tx.select().from(catalogApprovals).where(eq(catalogApprovals.requestId, requestId));
    const approval = steps.find((step) => step.stage === stage); if (!approval) throw new NotFoundError('Approval step not found');
    if (approval.decision !== 'pending') throw new ConflictError('Approval has already been decided');
    if (!approval.approverId) throw new ForbiddenError('Assign an approver before deciding this step');
    if (approval.approverId !== actorUserId && actor.membership.role !== 'admin') throw new Error('You are not assigned to this approval');
    if (steps.some((step) => step.stage !== stage && step.decisionBy === actorUserId)) throw new Error('The same person cannot decide both approval stages');
    if (stage === 'service_owner' && steps.find((step) => step.stage === 'manager')?.decision !== 'approved') throw new Error('Manager approval is required first');
    const [updatedApproval] = await tx.update(catalogApprovals).set({ decision, decisionBy: actorUserId, decisionAt: new Date(), comment: comment?.trim() || null, idempotencyKey: idempotencyKey ?? null }).where(and(eq(catalogApprovals.id, approval.id), eq(catalogApprovals.decision, 'pending'))).returning();
    if (!updatedApproval) throw new ConflictError('Approval has already been decided');
    const nextStatus = decision === 'rejected' ? 'rejected' : stage === 'service_owner' ? 'approved' : 'pending_approval';
    await tx.update(catalogRequests).set({ status: nextStatus, revision: request.revision + 1, updatedAt: new Date(), cancellationReason: decision === 'rejected' ? (comment?.trim() || 'Rejected') : null }).where(eq(catalogRequests.id, requestId));
    if (decision === 'approved' && stage === 'manager') {
      const owner = steps.find((s) => s.stage === 'service_owner');
      if (owner?.approverId) await queueApproval(tx, { ...request, revision: request.revision + 1 }, owner.approverId, 'service_owner');
    }
    if (nextStatus === 'approved') for (const [index, title] of checklists[request.itemType].entries()) await tx.insert(catalogTasks).values({ companyId, requestId, title, idempotencyKey: `checklist:${index}` }).onConflictDoNothing();
    await audit(tx, companyId, requestId, actorUserId, `catalog.${stage}_${decision}`, { revision: request.revision, comment: comment ?? null });
    return updatedApproval;
  });
}

export async function reassignCatalogApproval(companyId: string, actorUserId: string, actorRole: Role, requestId: string, stage: ApprovalStage, approverId: string) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only managers may reassign approvals');
  return getDb().transaction(async (tx) => {
    const request = await companyRequest(tx, companyId, requestId, true); if (request.status !== 'pending_approval') throw new ConflictError('Request is not awaiting approval'); await activeUser(tx, companyId, actorUserId); const candidate = await activeUser(tx, companyId, approverId);
    if (approverId === actorUserId) throw new ForbiddenError('Managers cannot reassign approvals to themselves');
    if (!approverRoles.includes(candidate.membership.role as Role) || approverId === request.requesterId) throw new Error('Invalid active approver');
    const steps = await tx.select().from(catalogApprovals).where(eq(catalogApprovals.requestId, requestId));
    if (steps.some((s) => s.stage !== stage && (s.approverId === approverId || s.decisionBy === approverId))) throw new Error('Choose an independent approver');
    const [approval] = await tx.update(catalogApprovals).set({ approverId }).where(and(eq(catalogApprovals.requestId, requestId), eq(catalogApprovals.stage, stage), eq(catalogApprovals.decision, 'pending'))).returning();
    if (!approval) throw new Error('Approval is no longer pending');
    await tx.update(catalogRequests).set({ revision: request.revision + 1, updatedAt: new Date() }).where(eq(catalogRequests.id, requestId));
    await queueApproval(tx, { ...request, revision: request.revision + 1 }, approverId, stage);
    await audit(tx, companyId, requestId, actorUserId, 'catalog.approval_reassigned', { stage, approverId }); return approval;
  });
}

export async function updateCatalogRequest(companyId: string, actorUserId: string, actorRole: Role, requestId: string, formData: unknown, revision?: number) {
  return getDb().transaction(async (tx) => {
    const request = await companyRequest(tx, companyId, requestId, true); if (request.requesterId !== actorUserId && !isStaff(actorRole)) throw new NotFoundError('Catalog request not found');
    if (!Number.isInteger(revision) || request.revision !== revision) throw new ConflictError('Request was changed; reload before editing');
    if (['cancelled', 'fulfilled'].includes(request.status)) throw new Error('This request can no longer be edited');
    const form = (await tx.select().from(catalogForms).where(eq(catalogForms.id, request.formId)))[0]; if (!form) throw new Error('Catalog form is unavailable');
    const data = validateCatalogFormData(form, formData); const changed = JSON.stringify(data) !== JSON.stringify(request.formData);
    if (!changed) return request;
    const previousApprovals = await tx.select().from(catalogApprovals).where(eq(catalogApprovals.requestId, requestId));
    await audit(tx, companyId, requestId, actorUserId, 'catalog.previous_approvals', { revision: request.revision, approvals: previousApprovals });
    await tx.update(catalogTasks).set({ status: 'open', startedAt: null, completedAt: null }).where(eq(catalogTasks.requestId, requestId));
    await tx.update(catalogApprovals).set({ decision: 'pending', decisionBy: null, decisionAt: null, comment: null, idempotencyKey: null }).where(eq(catalogApprovals.requestId, requestId));
    const [updated] = await tx.update(catalogRequests).set({ formData: data, status: 'pending_approval', revision: request.revision + 1, updatedAt: new Date(), cancellationReason: null }).where(eq(catalogRequests.id, requestId)).returning();
    const manager = previousApprovals.find((a) => a.stage === 'manager');
    if (manager?.approverId) await queueApproval(tx, updated, manager.approverId, 'manager');
    await audit(tx, companyId, requestId, actorUserId, 'catalog.request_reapproval_required', {}); return updated;
  });
}

export async function cancelCatalogRequest(companyId: string, actorUserId: string, actorRole: Role, requestId: string, reason: string) {
  const clean = cleanText(reason, 'Cancellation reason', 500);
  return getDb().transaction(async (tx) => { const request = await companyRequest(tx, companyId, requestId, true); if (request.requesterId !== actorUserId && !isStaff(actorRole)) throw new NotFoundError('Catalog request not found'); if (['cancelled', 'fulfilled'].includes(request.status)) throw new Error('Request cannot be cancelled'); const [updated] = await tx.update(catalogRequests).set({ status: 'cancelled', cancellationReason: clean, revision: request.revision + 1, updatedAt: new Date() }).where(eq(catalogRequests.id, requestId)).returning(); await audit(tx, companyId, requestId, actorUserId, 'catalog.request_cancelled', { reason: clean }); return updated; });
}

export async function addCatalogTask(companyId: string, actorUserId: string, actorRole: Role, requestId: string, title: string, assigneeId?: string | null, idempotencyKey?: string) {
  if (!isStaff(actorRole)) throw new ForbiddenError('Only staff may create fulfillment tasks'); const clean = cleanText(title, 'Task title', 200);
  return getDb().transaction(async (tx) => { const request = await companyRequest(tx, companyId, requestId, true); await activeUser(tx, companyId, actorUserId); if (request.status !== 'approved' && request.status !== 'in_fulfillment') throw new Error('Fulfillment tasks require an approved request'); if (assigneeId) await activeUser(tx, companyId, assigneeId); if (idempotencyKey) { const existing = (await tx.select().from(catalogTasks).where(and(eq(catalogTasks.requestId, requestId), eq(catalogTasks.idempotencyKey, idempotencyKey))))[0]; if (existing) return existing; } const [task] = await tx.insert(catalogTasks).values({ requestId, companyId, title: clean, assigneeId: assigneeId ?? null, idempotencyKey: idempotencyKey ?? null }).returning(); await audit(tx, companyId, requestId, actorUserId, 'catalog.task_added', { taskId: task.id }); return task; });
}

export async function updateCatalogTask(companyId: string, actorUserId: string, actorRole: Role, requestId: string, taskId: string, status: 'open' | 'in_progress' | 'completed' | 'cancelled') {
  if (!isStaff(actorRole)) throw new ForbiddenError('Only staff may update fulfillment tasks'); if (!['open','in_progress','completed','cancelled'].includes(status)) throw new Error('Invalid staff task update'); return getDb().transaction(async (tx) => { const request = await companyRequest(tx, companyId, requestId, true); if (request.status !== 'approved' && request.status !== 'in_fulfillment') throw new Error('Fulfillment tasks require an approved request'); const task = (await tx.select().from(catalogTasks).where(and(eq(catalogTasks.id, taskId), eq(catalogTasks.requestId, requestId), eq(catalogTasks.companyId, companyId))))[0]; if (!task) throw new NotFoundError('Fulfillment task not found'); const now = new Date(); const [updated] = await tx.update(catalogTasks).set({ status, startedAt: status === 'in_progress' ? task.startedAt ?? now : task.startedAt, completedAt: status === 'completed' ? task.completedAt ?? now : task.completedAt, updatedAt: now }).where(eq(catalogTasks.id, taskId)).returning(); await tx.update(catalogRequests).set({ status: status === 'in_progress' ? 'in_fulfillment' : request.status, updatedAt: now }).where(eq(catalogRequests.id, requestId)); await audit(tx, companyId, requestId, actorUserId, 'catalog.task_updated', { taskId, status }); return updated; });
}

async function queueApproval(tx: DatabaseExecutor, request: typeof catalogRequests.$inferSelect, approverId: string, stage: ApprovalStage) {
  const candidate = await activeUser(tx, request.companyId, approverId);
  // An approval notice contains no ticket note or attachment data.
  const reviewUrl = `${publicOrigin()}/catalog/${request.id}`;
  await queueMail(tx, request.companyId, 'approval', `approval:${request.id}:${stage}:${request.revision}:${approverId}`, { email: candidate.user.email, subject: 'Neander IT Service Desk approval required', preview: 'A service request is ready for your review.', text: `Review the ${request.itemType} request in Neander IT Service Desk.`, actionUrl: reviewUrl, actionLabel: 'Review request', requestId: request.id, revision: request.revision, stage, approverId });
}
export async function setCatalogOwner(companyId: string, actorRole: Role, formId: string, ownerId: string) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only managers may configure service owners');
  return getDb().transaction(async (tx) => {
    const owner = await activeUser(tx, companyId, ownerId); if (!approverRoles.includes(owner.membership.role)) throw new Error('Invalid owner');
    const [form] = await tx.update(catalogForms).set({ serviceOwnerId: ownerId }).where(and(eq(catalogForms.id, formId), eq(catalogForms.companyId, companyId))).returning();
    if (!form) throw new NotFoundError('Catalog form not found'); return form;
  });
}
export async function fulfillCatalogRequest(companyId: string, actorUserId: string, actorRole: Role, requestId: string, revision: number) {
  if (!isStaff(actorRole)) throw new ForbiddenError('Only staff may fulfill requests');
  return getDb().transaction(async (tx) => {
    const request = await companyRequest(tx, companyId, requestId, true);
    if (request.revision !== revision) throw new ConflictError('Request was changed; reload before fulfillment');
    if (!['approved', 'in_fulfillment'].includes(request.status)) throw new Error('Fulfillment requires an approved request');
    const tasks = await tx.select().from(catalogTasks).where(eq(catalogTasks.requestId, requestId));
    if (!tasks.length || tasks.some((t) => t.status !== 'completed')) throw new Error('Complete every checklist task before fulfillment');
    const [result] = await tx.update(catalogRequests).set({ status: 'fulfilled', revision: request.revision + 1, updatedAt: new Date() }).where(eq(catalogRequests.id, requestId)).returning();
    await audit(tx, companyId, requestId, actorUserId, 'catalog.fulfilled', { revision }); return result;
  });
}
export async function reassignInactiveApprovals(companyId: string, actorUserId: string, actorRole: Role, requestId: string) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only managers may repair inactive approvals');
  return getDb().transaction(async (tx) => {
    const request = await companyRequest(tx, companyId, requestId, true);
    if (request.status !== 'pending_approval') throw new ConflictError('Request is not awaiting approval');
    const steps = await tx.select().from(catalogApprovals).where(eq(catalogApprovals.requestId, requestId)).orderBy(asc(catalogApprovals.stage));
    let changed = 0;
    for (const step of steps.filter((s) => s.decision === 'pending')) {
      if (step.approverId && await findActiveUser(tx, companyId, step.approverId)) continue;
      changed += await reassignInactiveApprovalsInTransaction(tx, request, actorUserId, step.approverId, { onlyStepId: step.id });
    }
    return { changed };
  });
}

export async function reassignInactiveApprovalsInTransaction(tx: DatabaseExecutor, request: typeof catalogRequests.$inferSelect, actorUserId: string, excludeUserId: string | null, { onlyStepId, deactivating = false }: { onlyStepId?: string; deactivating?: boolean } = {}) {
  if (request.status !== 'pending_approval') return 0;
  const steps = await tx.select().from(catalogApprovals).where(eq(catalogApprovals.requestId, request.id));
  let changed = 0;
  const reassigned: { approverId: string; stage: ApprovalStage }[] = [];
  for (const step of steps.filter((item) => item.decision === 'pending' && item.approverId === excludeUserId && (!onlyStepId || item.id === onlyStepId))) {
    const used = steps.filter((item) => item.id !== step.id).flatMap((item) => [item.approverId, item.decisionBy].filter((id): id is string => !!id));
    const mustReserveOwner = step.stage === 'manager' && steps.some((sibling) => sibling.stage === 'service_owner'
      && sibling.decision === 'pending' && sibling.approverId === null);
    const [form] = !excludeUserId || mustReserveOwner
      ? await tx.select({ owner: catalogForms.serviceOwnerId, requiresOwner: catalogForms.requiresConfiguredOwner })
        .from(catalogForms).where(and(eq(catalogForms.id, request.formId), eq(catalogForms.companyId, request.companyId))).for('share')
      : [];
    // Keep the configured owner available for the pending owner stage during either manager repair path.
    if (mustReserveOwner && form?.requiresOwner && form.owner) used.push(form.owner);
    let preferred: string | null | undefined;
    let lastResort: string | undefined;
    let mustUseConfiguredOwner = false;
    if (excludeUserId) {
      used.push(excludeUserId);
      if (onlyStepId && (await findActiveUser(tx, request.companyId, actorUserId))?.membership.role !== 'admin') {
        used.push(actorUserId);
      }
    } else if (step.stage === 'manager') {
      used.push(actorUserId);
      preferred = (await findActiveUser(tx, request.companyId, request.requesterId))?.membership.managerId;
    } else {
      preferred = form?.owner;
      // Only an explicit administrator repair may assign its operator on an ownerless form.
      const mayAssignActor = Boolean(onlyStepId)
        && (preferred === actorUserId || (form?.owner === null && !form.requiresOwner))
        && (await findActiveUser(tx, request.companyId, actorUserId))?.membership.role === 'admin';
      mustUseConfiguredOwner = (mayAssignActor && preferred === actorUserId) || form?.requiresOwner === true;
      if (!mayAssignActor) used.push(actorUserId);
      else if (!mustUseConfiguredOwner) lastResort = actorUserId;
    }
    const approverId = mustUseConfiguredOwner
      ? await requireConfiguredOwner(tx, request.companyId, preferred, [request.requesterId, ...used])
      : await findApprover(tx, request.companyId, approverRoles, request.requesterId, used, preferred, step.stage === 'manager', lastResort);
    if (!approverId && !deactivating) throw new Error('No active approver is available for this company');
    await tx.update(catalogApprovals).set({ approverId }).where(eq(catalogApprovals.id, step.id));
    step.approverId = approverId;
    if (approverId) reassigned.push({ approverId, stage: step.stage });
    const action = approverId ? 'catalog.inactive_approver_reassigned' : 'catalog.inactive_approver_cleared';
    await audit(tx, request.companyId, request.id, actorUserId, action, { stage: step.stage, from: excludeUserId, approverId });
    changed++;
  }
  if (changed) {
    const [updated] = await tx.update(catalogRequests).set({ revision: request.revision + 1, updatedAt: new Date() }).where(eq(catalogRequests.id, request.id)).returning();
    for (const step of reassigned) await queueApproval(tx, updated ?? { ...request, revision: request.revision + 1 }, step.approverId, step.stage);
  }
  return changed;
}
