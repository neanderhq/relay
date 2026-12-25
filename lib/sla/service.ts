import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assets, groups, memberships, routingRules, services, slaEvents, slaHolidays, slaPolicies, ticketSlaSnapshots, tickets, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { ForbiddenError, NotFoundError, ValidationError } from '../validation.ts';
import type { TicketPriority, TicketStatus } from '../tickets/service.ts';
import { queueMail } from '../jobs/queue.ts';
import { assertCanWork, ticketAccess, visibleTicket } from '../tickets/access.ts';

export type TimeWindow = { start: string; end: string };
export type WorkingHours = Record<string, TimeWindow[]>;
export type SlaTargets = Record<TicketPriority, { firstResponseSeconds: number; resolutionSeconds: number }>;
export const defaultWorkingHours: WorkingHours = { '0': [], '1': [{ start: '09:00', end: '17:00' }], '2': [{ start: '09:00', end: '17:00' }], '3': [{ start: '09:00', end: '17:00' }], '4': [{ start: '09:00', end: '17:00' }], '5': [{ start: '09:00', end: '17:00' }], '6': [] };
const staffRoles: Role[] = ['admin', 'it_manager', 'technician'];
const stoppedStatuses: TicketStatus[] = ['resolved', 'closed', 'cancelled'];
export const defaultTargets: SlaTargets = { p1: { firstResponseSeconds: 15 * 60, resolutionSeconds: 4 * 3600 }, p2: { firstResponseSeconds: 60 * 60, resolutionSeconds: 8 * 3600 }, p3: { firstResponseSeconds: 4 * 3600, resolutionSeconds: 2 * 86400 }, p4: { firstResponseSeconds: 8 * 3600, resolutionSeconds: 5 * 86400 } };

function localParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { weekday, date: `${get('year')}-${get('month')}-${get('day')}`, minute: Number(get('hour')) * 60 + Number(get('minute')) };
}

export function isWorkingMinute(at: Date, timezone: string, workingHours: WorkingHours, holidays: string[] = []) {
  const local = localParts(at, timezone); if (holidays.includes(local.date)) return false;
  return (workingHours[String(local.weekday)] ?? []).some((w) => { const [sh, sm] = w.start.split(':').map(Number); const [eh, em] = w.end.split(':').map(Number); return local.minute >= sh * 60 + sm && local.minute < eh * 60 + em; });
}

export function businessSecondsBetween(start: Date, end: Date, options: { timezone: string; workingHours: WorkingHours; holidays?: string[]; paused?: boolean }) { return businessWorkingSeconds(start, end, options); }
export function businessWorkingSeconds(from: Date, to: Date, policy: { timezone: string; workingHours: WorkingHours; holidays?: string[]; paused?: boolean }) {
  if (policy.paused || to <= from) return 0;
  let date = localDateAt(from, policy.timezone); const last = localDateAt(to, policy.timezone); let milliseconds = 0;
  while (date <= last) {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (!(policy.holidays ?? []).includes(date)) for (const window of policy.workingHours[String(weekday)] ?? []) {
      const [sh, sm] = window.start.split(':').map(Number); const [eh, em] = window.end.split(':').map(Number);
      const start = localBoundaryToUtc(date, sh * 60 + sm, policy.timezone); const end = localBoundaryToUtc(date, eh * 60 + em, policy.timezone);
      milliseconds += Math.max(0, Math.min(to.getTime(), end.getTime()) - Math.max(from.getTime(), start.getTime()));
    }
    if (date === last) break; date = localDateAdd(date, 1);
  }
  return Math.floor(milliseconds / 1000);
}

// Work in exact local-date windows and convert each boundary independently. This
// preserves the actual 23/25-hour DST day while counting only configured minutes.
function localDateAdd(value: string, days: number) { const [y, m, d] = value.split('-').map(Number); const date = new Date(Date.UTC(y, m - 1, d + days)); return date.toISOString().slice(0, 10); }
function localDateAt(instant: Date, timezone: string) { return localParts(instant, timezone).date; }
function localBoundaryToUtc(date: string, minute: number, timezone: string) {
  const [year, month, day] = date.split('-').map(Number); const target = Date.UTC(year, month - 1, day, Math.floor(minute / 60), minute % 60);
  let candidate = target;
  for (let i = 0; i < 4; i++) {
    const parts = localParts(new Date(candidate), timezone); const [py, pm, pd] = parts.date.split('-').map(Number);
    const represented = Date.UTC(py, pm - 1, pd, Math.floor(parts.minute / 60), parts.minute % 60);
    const delta = target - represented; if (!delta) break; candidate += delta;
  }
  return new Date(candidate);
}
export function businessDueAt(from: Date, seconds: number, timezone: string, workingHours: WorkingHours) {
  let remaining = seconds; let date = localDateAt(from, timezone);
  for (let day = 0; day < 3660; day++, date = localDateAdd(date, 1)) {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    for (const window of workingHours[String(weekday)] ?? []) {
      const [sh, sm] = window.start.split(':').map(Number), [eh, em] = window.end.split(':').map(Number);
      const start = localBoundaryToUtc(date, sh * 60 + sm, timezone), end = localBoundaryToUtc(date, eh * 60 + em, timezone);
      const available = Math.max(0, (end.getTime() - Math.max(from.getTime(), start.getTime())) / 1000);
      if (remaining <= available) return new Date(Math.max(from.getTime(), start.getTime()) + remaining * 1000);
      remaining -= available;
    }
  }
  return new Date(from.getTime() + seconds * 1000);
}
export function businessMinutesBetween(from: Date, to: Date, policy: { timezone: string; workingHours: WorkingHours; holidays?: string[] }) {
  return Math.floor(businessWorkingSeconds(from, to, policy) / 60);
}

export function calculateSlaProgress(input: { openedAt: Date; now: Date; lastCalculatedAt: Date; status: TicketStatus; firstResponseAt?: Date | null; firstResponseElapsedSeconds: number; resolutionElapsedSeconds: number; timezone: string; workingHours: WorkingHours; holidays?: string[]; allowedPauseStatuses: string[] }) {
  const paused = input.allowedPauseStatuses.includes(input.status) || stoppedStatuses.includes(input.status); const increment = businessWorkingSeconds(input.lastCalculatedAt, input.now, { timezone: input.timezone, workingHours: input.workingHours, holidays: input.holidays }) * (paused ? 0 : 1);
  return { firstResponseElapsedSeconds: input.firstResponseAt ? input.firstResponseElapsedSeconds : input.firstResponseElapsedSeconds + increment, resolutionElapsedSeconds: input.resolutionElapsedSeconds + increment, paused, increment };
}

async function activePolicy(tx: DatabaseExecutor, companyId: string) { return (await tx.select().from(slaPolicies).where(and(eq(slaPolicies.companyId, companyId), eq(slaPolicies.active, true))).orderBy(asc(slaPolicies.createdAt)).limit(1))[0]; }
async function ticketFor(tx: DatabaseExecutor, companyId: string, ticketId: string) { const row = (await tx.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.companyId, companyId))))[0]; if (!row) throw new NotFoundError('Ticket not found'); return row; }

export async function ensureTicketSla(tx: DatabaseExecutor, companyId: string, ticket: typeof tickets.$inferSelect) {
  const existing = (await tx.select().from(ticketSlaSnapshots).where(eq(ticketSlaSnapshots.ticketId, ticket.id)))[0]; if (existing) return existing;
  const policy = await activePolicy(tx, companyId); if (!policy) return null;
  const target = (policy.targets as SlaTargets)[ticket.priority as TicketPriority] ?? defaultTargets[ticket.priority as TicketPriority];
  const [snapshot] = await tx.insert(ticketSlaSnapshots).values({ companyId, ticketId: ticket.id, policyId: policy.id, priority: ticket.priority, firstResponseTargetSeconds: target.firstResponseSeconds, resolutionTargetSeconds: target.resolutionSeconds, lastCalculatedAt: ticket.createdAt ?? new Date() }).returning();
  return snapshot;
}

async function lockedSnapshot(tx: DatabaseExecutor, companyId: string, ticketId: string) { return (await tx.select().from(ticketSlaSnapshots).where(and(eq(ticketSlaSnapshots.companyId, companyId), eq(ticketSlaSnapshots.ticketId, ticketId))).for('update'))[0]; }

// Accrues business time since the last calculation under the status the ticket held during that interval; breach flags only ever latch on.
async function accrue(tx: DatabaseExecutor, companyId: string, snapshot: typeof ticketSlaSnapshots.$inferSelect, openedAt: Date, status: TicketStatus, now: Date) {
  const policy = (await tx.select().from(slaPolicies).where(and(eq(slaPolicies.id, snapshot.policyId), eq(slaPolicies.companyId, companyId))))[0]; if (!policy) return null;
  const holidays = (await tx.select({ holidayDate: slaHolidays.holidayDate }).from(slaHolidays).where(and(eq(slaHolidays.companyId, companyId), eq(slaHolidays.policyId, policy.id)))).map((row) => String(row.holidayDate));
  const workingHours = policy.workingHours as WorkingHours; const pauseStatuses = policy.allowedPauseStatuses ?? [];
  const progress = calculateSlaProgress({ openedAt, now, lastCalculatedAt: snapshot.lastCalculatedAt, status, firstResponseAt: snapshot.firstResponseAt, firstResponseElapsedSeconds: snapshot.firstResponseElapsedSeconds, resolutionElapsedSeconds: snapshot.resolutionElapsedSeconds, timezone: policy.timezone, workingHours, holidays, allowedPauseStatuses: [...pauseStatuses, ...stoppedStatuses] });
  const pausedSeconds = pauseStatuses.includes(status) ? businessWorkingSeconds(snapshot.lastCalculatedAt, now, { timezone: policy.timezone, workingHours, holidays }) : 0;
  const responseBreached = snapshot.responseBreached || progress.firstResponseElapsedSeconds >= snapshot.firstResponseTargetSeconds;
  const resolutionBreached = snapshot.resolutionBreached || progress.resolutionElapsedSeconds >= snapshot.resolutionTargetSeconds;
  return { policy, patch: { firstResponseElapsedSeconds: progress.firstResponseElapsedSeconds, resolutionElapsedSeconds: progress.resolutionElapsedSeconds, accumulatedPausedSeconds: snapshot.accumulatedPausedSeconds + pausedSeconds, paused: pauseStatuses.includes(status), responseBreached, resolutionBreached, responseBreachedAt: snapshot.responseBreachedAt ?? (responseBreached ? now : null), resolutionBreachedAt: snapshot.resolutionBreachedAt ?? (resolutionBreached ? now : null), lastCalculatedAt: now, updatedAt: now } };
}

export async function recordTicketChange(tx: DatabaseExecutor, companyId: string, ticket: typeof tickets.$inferSelect, previous: typeof tickets.$inferSelect | null) {
  const created = await ensureTicketSla(tx, companyId, ticket); if (!created) return null;
  const snapshot = await lockedSnapshot(tx, companyId, ticket.id); if (!snapshot) return null;
  const accrued = await accrue(tx, companyId, snapshot, ticket.createdAt, previous?.status ?? ticket.status, new Date()); if (!accrued) return snapshot;
  const target = (accrued.policy.targets as SlaTargets)[ticket.priority as TicketPriority] ?? defaultTargets[ticket.priority as TicketPriority];
  const patch: Partial<typeof ticketSlaSnapshots.$inferInsert> = { ...accrued.patch, priority: ticket.priority, firstResponseTargetSeconds: target.firstResponseSeconds, resolutionTargetSeconds: target.resolutionSeconds };
  if (previous && ['resolved', 'closed'].includes(previous.status) && ticket.status === 'reopened') { patch.reopenCount = snapshot.reopenCount + 1; patch.cycle = snapshot.cycle + 1; patch.resolvedAt = null; }
  else if (['resolved', 'closed', 'cancelled'].includes(ticket.status) && !snapshot.resolvedAt) patch.resolvedAt = new Date();
  const [updated] = await tx.update(ticketSlaSnapshots).set(patch).where(eq(ticketSlaSnapshots.id, snapshot.id)).returning(); return updated;
}

export async function recordHumanResponse(tx: DatabaseExecutor, companyId: string, ticketId: string, at = new Date()) {
  const snapshot = await lockedSnapshot(tx, companyId, ticketId);
  if (!snapshot || snapshot.firstResponseAt) return snapshot;
  const ticket = await ticketFor(tx, companyId, ticketId); const accrued = await accrue(tx, companyId, snapshot, ticket.createdAt, ticket.status, at);
  const [updated] = await tx.update(ticketSlaSnapshots).set({ ...(accrued?.patch ?? {}), firstResponseAt: at, updatedAt: at }).where(and(eq(ticketSlaSnapshots.id, snapshot.id), isNull(ticketSlaSnapshots.firstResponseAt))).returning(); return updated ?? snapshot;
}

export async function tickSla(now = new Date()) {
  return getDb().transaction(async (tx) => {
    const lock = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext('relay-sla-tick')) as locked`);
    if (!(lock.rows as Array<{ locked: boolean }>)[0]?.locked) return { locked: false, tickets: 0, reminders: 0 };
    const candidates = await tx.select({ id: tickets.id, companyId: tickets.companyId }).from(ticketSlaSnapshots).innerJoin(tickets, eq(tickets.id, ticketSlaSnapshots.ticketId)).where(notInArray(tickets.status, ['resolved', 'closed', 'cancelled'])).orderBy(asc(tickets.createdAt)); let reminders = 0;
    for (const candidate of candidates) {
      const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, candidate.id)).for('update', { skipLocked: true }); if (!ticket) continue;
      const snapshot = await lockedSnapshot(tx, ticket.companyId, ticket.id); if (!snapshot) continue;
      const accrued = await accrue(tx, ticket.companyId, snapshot, ticket.createdAt, ticket.status, now); if (!accrued) continue;
      const [updated] = await tx.update(ticketSlaSnapshots).set({ ...accrued.patch, resolvedAt: ['resolved','closed','cancelled'].includes(ticket.status) ? snapshot.resolvedAt ?? now : ticket.status === 'reopened' ? null : snapshot.resolvedAt }).where(eq(ticketSlaSnapshots.id, snapshot.id)).returning();
      const clocks = [
        { name: 'response', elapsed: updated.firstResponseElapsedSeconds, target: updated.firstResponseTargetSeconds, stopped: Boolean(updated.firstResponseAt) },
        { name: 'resolution', elapsed: updated.resolutionElapsedSeconds, target: updated.resolutionTargetSeconds, stopped: Boolean(updated.resolvedAt) },
      ];
      for (const clock of clocks) if (!clock.stopped && clock.target > 0) for (const threshold of [75, 100]) if (clock.elapsed * 100 >= clock.target * threshold) {
        const cycle = clock.name === 'response' ? 1 : updated.cycle;
        const eventKey = `sla:${ticket.id}:${clock.name}:${threshold}:${cycle}`;
        const inserted = await tx.insert(slaEvents).values({ companyId: ticket.companyId, ticketId: ticket.id, snapshotId: updated.id, eventType: `sla.${clock.name}.${threshold}`, dueAt: now, eventKey, details: { threshold, cycle, elapsedSeconds: clock.elapsed, targetSeconds: clock.target } }).onConflictDoNothing({ target: [slaEvents.companyId, slaEvents.eventKey] }).returning();
        reminders += inserted.length;
        if (inserted.length) {
          let recipients: string[] = [];
          if (threshold === 100) recipients = (await tx.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, ticket.companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, ['admin', 'it_manager']))).orderBy(asc(users.id)).limit(1)).map((row) => row.email);
          else if (ticket.assigneeId) recipients = (await tx.select({ email: users.email }).from(users).where(eq(users.id, ticket.assigneeId))).map((row) => row.email);
          else if (ticket.groupId) recipients = (await tx.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, ticket.companyId), eq(memberships.active, true), eq(users.active, true), eq(memberships.groupId, ticket.groupId), inArray(memberships.role, staffRoles))).orderBy(asc(users.id))).map((row) => row.email);
          else recipients = (await tx.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, ticket.companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, ['admin', 'it_manager']))).orderBy(asc(users.id)).limit(1)).map((row) => row.email);
          const kind = threshold === 100 ? 'sla_escalation' : 'sla_reminder';
          for (const email of recipients) await queueMail(tx, ticket.companyId, kind, recipients.length > 1 ? `${eventKey}:${email}` : eventKey, { email, subject: `Neander IT Service Desk ${clock.name} SLA ${threshold === 100 ? 'escalation' : 'reminder'}`, preview: 'The service target changed for a ticket in your queue.', text: `Ticket ${ticket.id} has reached the ${threshold}% ${clock.name} service target.`, ticketId: ticket.id });
          await tx.update(slaEvents).set({ status: 'processed', processedAt: now }).where(and(eq(slaEvents.id, inserted[0].id), eq(slaEvents.status, 'pending')));
        }
      }
    }
    const inventory = await tx.select().from(assets);
    for (const asset of inventory) for (const [kind, value] of [['warranty', asset.warrantyExpires], ['renewal', asset.renewalDate]] as const) {
      if (!value || ['retired', 'lost'].includes(asset.status)) continue;
      const date = String(value).slice(0, 10); const due = new Date(`${date}T00:00:00Z`);
      if (due.getTime() - now.getTime() > 30 * 86400000) continue;
      const owner = asset.serviceId ? (await tx.select({ email: users.email }).from(assets).innerJoin(services, eq(services.id, assets.serviceId)).innerJoin(memberships, and(eq(memberships.companyId, asset.companyId), eq(memberships.userId, services.ownerId), eq(memberships.active, true))).innerJoin(users, and(eq(users.id, memberships.userId), eq(users.active, true))).where(eq(assets.id, asset.id)).limit(1))[0] : undefined;
      const recipient = owner ?? (await tx.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, asset.companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, ['admin', 'it_manager']))).orderBy(asc(users.id)).limit(1))[0];
      if (!recipient) continue;
      await queueMail(tx, asset.companyId, 'asset_alert', `asset-alert:${asset.id}:${kind}:${date}`, { email: recipient.email, subject: `Asset ${kind} due soon`, preview: `An asset ${kind} is due soon.`, text: `${asset.assetTag} ${kind} is due on ${date}.`, assetId: asset.id });
    }
    return { locked: true, tickets: candidates.length, reminders };
  });
}

function validatePolicyInput(input: { timezone: string; targets: SlaTargets; workingHours: WorkingHours }) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone }).format(); } catch { throw new Error('Invalid timezone'); }
  for (const priority of ['p1', 'p2', 'p3', 'p4'] as const) { const target = input.targets[priority]; if (!target || !Number.isInteger(target.firstResponseSeconds) || !Number.isInteger(target.resolutionSeconds) || target.firstResponseSeconds < 0 || target.resolutionSeconds < 0) throw new Error(`Invalid ${priority} SLA target`); }
  for (const windows of Object.values(input.workingHours)) for (const window of windows) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(window.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(window.end) || window.start >= window.end) throw new Error('Invalid working-hours window');
}
export async function createPolicy(companyId: string, actorRole: Role, input: { name: string; timezone: string; targets?: SlaTargets; workingHours?: WorkingHours; allowedPauseStatuses?: string[] }) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only administrators may manage SLA policies');
  if (!input.name.trim() || !input.timezone.trim()) throw new Error('Policy name and timezone are required');
  const targets = input.targets ?? defaultTargets; const workingHours = input.workingHours ?? defaultWorkingHours; validatePolicyInput({ timezone: input.timezone, targets, workingHours });
  return getDb().insert(slaPolicies).values({ companyId, name: input.name.trim(), timezone: input.timezone, targets, workingHours, allowedPauseStatuses: input.allowedPauseStatuses ?? ['pending'] }).returning();
}
export async function listPolicies(companyId: string, actorRole: Role) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view SLA policies'); return getDb().select().from(slaPolicies).where(eq(slaPolicies.companyId, companyId)).orderBy(asc(slaPolicies.createdAt)); }
export async function createHoliday(companyId: string, actorRole: Role, input: { policyId: string; holidayDate: string; name: string }) { if (!['admin', 'it_manager'].includes(actorRole)) throw new ForbiddenError('Only administrators may manage holidays'); if (!/^\d{4}-\d{2}-\d{2}$/.test(input.holidayDate) || !input.name.trim()) throw new Error('Holiday date and name are required'); const policy = (await getDb().select({ id: slaPolicies.id }).from(slaPolicies).where(and(eq(slaPolicies.id, input.policyId), eq(slaPolicies.companyId, companyId))))[0]; if (!policy) throw new Error('SLA policy not found'); return getDb().insert(slaHolidays).values({ companyId, policyId: input.policyId, holidayDate: input.holidayDate, name: input.name.trim() }).returning(); }
export async function listHolidays(companyId: string, actorRole: Role, policyId: string) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view SLA holidays'); return getDb().select().from(slaHolidays).where(and(eq(slaHolidays.companyId, companyId), eq(slaHolidays.policyId, policyId))).orderBy(asc(slaHolidays.holidayDate)); }
export async function listSlaQueue(companyId: string, userId: string, role: Role) { return getDb().select({ ticket: { id: tickets.id, subject: tickets.subject, status: tickets.status, priority: tickets.priority, assigneeId: tickets.assigneeId }, snapshot: ticketSlaSnapshots }).from(ticketSlaSnapshots).innerJoin(tickets, eq(tickets.id, ticketSlaSnapshots.ticketId)).where(ticketAccess(companyId, userId, role)).orderBy(asc(ticketSlaSnapshots.resolutionBreached), asc(tickets.createdAt)); }

export async function listRoutingRules(companyId: string, actorRole: Role) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view routing rules'); return getDb().select().from(routingRules).where(eq(routingRules.companyId, companyId)).orderBy(asc(routingRules.sortOrder)); }
function eligibleRoutingStaff(companyId: string) {
  return and(eq(memberships.companyId, companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, staffRoles));
}

type RoutingRuleInput = Pick<typeof routingRules.$inferInsert, 'name' | 'priority' | 'targetGroupId' | 'targetAssigneeId' | 'sortOrder'>;

export async function createRoutingRule(companyId: string, role: Role, input: RoutingRuleInput) {
  if (role !== 'admin' && role !== 'it_manager') throw new ForbiddenError('Only managers may manage routing rules');
  if (!input.name) throw new ValidationError('Rule name is required');
  return getDb().transaction(async (tx) => {
    if (input.targetAssigneeId) {
      const [assignee] = await tx.select({ id: users.id }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eligibleRoutingStaff(companyId), eq(memberships.userId, input.targetAssigneeId))).for('share');
      if (!assignee) throw new ValidationError('Routing assignee must be active IT staff in this company');
    }
    if (input.targetGroupId) {
      const [group] = await tx.select({ id: groups.id }).from(groups)
        .where(and(eq(groups.companyId, companyId), eq(groups.id, input.targetGroupId))).for('share');
      if (!group) throw new ValidationError('Routing group must belong to this company');
    }
    const [rule] = await tx.insert(routingRules).values({ ...input, companyId }).returning();
    return rule;
  });
}

export async function routeTicket(tx: DatabaseExecutor, companyId: string, ticket: Pick<typeof tickets.$inferSelect, 'priority' | 'assigneeId' | 'groupId'>) {
  const rules = await tx.select().from(routingRules).where(and(eq(routingRules.companyId, companyId), eq(routingRules.active, true))).orderBy(asc(routingRules.sortOrder));
  const rule = rules.find((r) => !r.priority || r.priority === ticket.priority); if (!rule) return ticket.assigneeId;
  const assignable = eligibleRoutingStaff(companyId);
  if (rule.targetAssigneeId) { const member = (await tx.select({ membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(assignable, eq(memberships.userId, rule.targetAssigneeId))))[0]; if (member) { try { await assertCanWork(tx, companyId, rule.targetAssigneeId, ticket.groupId); return rule.targetAssigneeId; } catch { /* Skip candidates outside the sensitive queue. */ } } }
  if (rule.targetGroupId) { const candidates = await tx.select({ membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(assignable, eq(memberships.groupId, rule.targetGroupId))).orderBy(asc(memberships.userId)); for (const { membership } of candidates) { try { await assertCanWork(tx, companyId, membership.userId, ticket.groupId); return membership.userId; } catch { /* Skip candidates outside the sensitive queue. */ } } }
  return ticket.assigneeId;
}

export async function enqueueSlaEvent(companyId: string, ticketId: string, snapshotId: string, eventType: string, dueAt: Date, eventKey: string, details: Record<string, unknown> = {}) {
  return getDb().insert(slaEvents).values({ companyId, ticketId, snapshotId, eventType, dueAt, eventKey, details }).onConflictDoNothing({ target: [slaEvents.companyId, slaEvents.eventKey] }).returning();
}
export async function processSlaEvent(companyId: string, eventId: string) { const [event] = await getDb().update(slaEvents).set({ status: 'processed', processedAt: new Date() }).where(and(eq(slaEvents.id, eventId), eq(slaEvents.companyId, companyId), eq(slaEvents.status, 'pending'))).returning(); return event ?? null; }

export async function getTicketSla(companyId: string, actorUserId: string, actorRole: Role, ticketId: string) { await visibleTicket(getDb(), companyId, actorUserId, actorRole, ticketId); return (await getDb().select({ snapshot: ticketSlaSnapshots, policy: slaPolicies }).from(ticketSlaSnapshots).innerJoin(slaPolicies, eq(slaPolicies.id, ticketSlaSnapshots.policyId)).where(and(eq(ticketSlaSnapshots.companyId, companyId), eq(ticketSlaSnapshots.ticketId, ticketId))))[0] ?? null; }

