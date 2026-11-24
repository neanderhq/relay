import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assets, deliveryJobs, memberships, routingRules, slaEvents, slaHolidays, slaPolicies, ticketSlaSnapshots, tickets, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { ForbiddenError } from '../validation.ts';
import type { TicketPriority, TicketStatus } from '../tickets/service.ts';
import { queueMail } from '../jobs/queue.ts';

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

export function businessSecondsBetween(start: Date, end: Date, options: { timezone: string; workingHours: WorkingHours; holidays?: string[]; paused?: boolean } ) {
  if (options.paused || end <= start) return 0;
  const step = 60_000; let cursor = new Date(start); let seconds = 0;
  while (cursor < end) { const next = new Date(Math.min(cursor.getTime() + step, end.getTime())); if (isWorkingMinute(cursor, options.timezone, options.workingHours, options.holidays)) seconds += (next.getTime() - cursor.getTime()) / 1000; cursor = next; }
  return Math.floor(seconds);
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
export function businessMinutesBetween(from: Date, to: Date, policy: { timezone: string; workingHours: WorkingHours; holidays?: string[] }) {
  if (to <= from) return 0;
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
  return Math.floor(milliseconds / 60_000);
}

export function calculateSlaProgress(input: { openedAt: Date; now: Date; lastCalculatedAt: Date; status: TicketStatus; firstResponseAt?: Date | null; firstResponseElapsedSeconds: number; resolutionElapsedSeconds: number; timezone: string; workingHours: WorkingHours; holidays?: string[]; allowedPauseStatuses: string[] }) {
  const paused = input.allowedPauseStatuses.includes(input.status) || stoppedStatuses.includes(input.status); const increment = businessSecondsBetween(input.lastCalculatedAt, input.now, { timezone: input.timezone, workingHours: input.workingHours, holidays: input.holidays, paused });
  return { firstResponseElapsedSeconds: input.firstResponseAt ? input.firstResponseElapsedSeconds : input.firstResponseElapsedSeconds + increment, resolutionElapsedSeconds: input.resolutionElapsedSeconds + increment, paused, increment };
}

async function activePolicy(tx: DatabaseExecutor, companyId: string) { return (await tx.select().from(slaPolicies).where(and(eq(slaPolicies.companyId, companyId), eq(slaPolicies.active, true))).orderBy(asc(slaPolicies.createdAt)).limit(1))[0]; }
async function ticketFor(tx: DatabaseExecutor, companyId: string, ticketId: string) { const row = (await tx.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.companyId, companyId))))[0]; if (!row) throw new Error('Ticket not found'); return row; }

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
  const pausedSeconds = pauseStatuses.includes(status) ? businessSecondsBetween(snapshot.lastCalculatedAt, now, { timezone: policy.timezone, workingHours, holidays }) : 0;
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
  else if (['resolved', 'closed'].includes(ticket.status) && !snapshot.resolvedAt) patch.resolvedAt = new Date();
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
    if (!(lock as unknown as Array<{ locked: boolean }>)[0]?.locked) return { locked: false, tickets: 0, reminders: 0 };
    const rows = await tx.select({ ticket: tickets, snapshot: ticketSlaSnapshots }).from(ticketSlaSnapshots).innerJoin(tickets, eq(tickets.id, ticketSlaSnapshots.ticketId)).orderBy(asc(tickets.createdAt)); let reminders = 0;
    for (const row of rows) {
      const snapshot = await lockedSnapshot(tx, row.ticket.companyId, row.ticket.id); if (!snapshot) continue;
      const accrued = await accrue(tx, row.ticket.companyId, snapshot, row.ticket.createdAt, row.ticket.status, now); if (!accrued) continue;
      const [updated] = await tx.update(ticketSlaSnapshots).set({ ...accrued.patch, resolvedAt: ['resolved','closed','cancelled'].includes(row.ticket.status) ? snapshot.resolvedAt ?? now : row.ticket.status === 'reopened' ? null : snapshot.resolvedAt }).where(eq(ticketSlaSnapshots.id, snapshot.id)).returning();
      const clocks = [
        { name: 'response', elapsed: updated.firstResponseElapsedSeconds, target: updated.firstResponseTargetSeconds, stopped: Boolean(updated.firstResponseAt) },
        { name: 'resolution', elapsed: updated.resolutionElapsedSeconds, target: updated.resolutionTargetSeconds, stopped: Boolean(updated.resolvedAt) },
      ];
      for (const clock of clocks) if (clock.target > 0) for (const threshold of [75, 100]) if (clock.elapsed * 100 >= clock.target * threshold) {
        const eventKey = `sla:${row.ticket.id}:${clock.name}:${threshold}:${updated.cycle}`;
        const inserted = await tx.insert(slaEvents).values({ companyId: row.ticket.companyId, ticketId: row.ticket.id, snapshotId: updated.id, eventType: `sla.${clock.name}.${threshold}`, dueAt: now, eventKey, details: { threshold, cycle: updated.cycle, elapsedSeconds: clock.elapsed, targetSeconds: clock.target } }).onConflictDoNothing({ target: [slaEvents.companyId, slaEvents.eventKey] }).returning();
        reminders += inserted.length;
        if(inserted.length){const recipient=(await tx.select({email:users.email}).from(users).where(eq(users.id,row.ticket.requesterId)))[0];if(recipient)await queueMail(tx,row.ticket.companyId,'sla_reminder',eventKey,{email:recipient.email,subject:`Relay ${clock.name} SLA reminder`,text:`Ticket ${row.ticket.id} has reached the ${threshold}% ${clock.name} service target.`});}
      }
    }
    const inventory = await tx.select().from(assets);
    for (const asset of inventory) for (const [kind, value] of [['warranty', asset.warrantyExpires], ['renewal', asset.renewalDate]] as const) {
      if (!value || new Date(`${String(value).slice(0, 10)}T00:00:00Z`) > now) continue;
      const date = String(value).slice(0, 10);
      await tx.insert(deliveryJobs).values({ companyId: asset.companyId, kind: `asset.${kind}`, eventKey: `asset:${asset.id}:${kind}:${date}`, payload: JSON.stringify({ assetId: asset.id, assetTag: asset.assetTag, kind, date }) }).onConflictDoNothing({ target: [deliveryJobs.companyId, deliveryJobs.eventKey] });
    }
    return { locked: true, tickets: rows.length, reminders };
  });
}

function validatePolicyInput(input: { timezone: string; targets: SlaTargets; workingHours: WorkingHours }) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone }).format(); } catch { throw new Error('Invalid timezone'); }
  for (const priority of ['p1', 'p2', 'p3', 'p4'] as const) { const target = input.targets[priority]; if (!target || !Number.isInteger(target.firstResponseSeconds) || !Number.isInteger(target.resolutionSeconds) || target.firstResponseSeconds < 0 || target.resolutionSeconds < 0) throw new Error(`Invalid ${priority} SLA target`); }
  for (const windows of Object.values(input.workingHours)) for (const window of windows) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(window.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(window.end) || window.start >= window.end) throw new Error('Invalid working-hours window');
}
export async function createPolicy(companyId: string, actorRole: Role, input: { name: string; timezone: string; targets?: SlaTargets; workingHours?: WorkingHours; allowedPauseStatuses?: string[] }) {
  if (!['admin', 'it_manager'].includes(actorRole)) throw new Error('Only administrators may manage SLA policies');
  if (!input.name.trim() || !input.timezone.trim()) throw new Error('Policy name and timezone are required');
  const targets = input.targets ?? defaultTargets; const workingHours = input.workingHours ?? defaultWorkingHours; validatePolicyInput({ timezone: input.timezone, targets, workingHours });
  return getDb().insert(slaPolicies).values({ companyId, name: input.name.trim(), timezone: input.timezone, targets, workingHours, allowedPauseStatuses: input.allowedPauseStatuses ?? ['pending'] }).returning();
}
export async function listPolicies(companyId: string, actorRole: Role) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view SLA policies'); return getDb().select().from(slaPolicies).where(eq(slaPolicies.companyId, companyId)).orderBy(asc(slaPolicies.createdAt)); }
export async function createHoliday(companyId: string, actorRole: Role, input: { policyId: string; holidayDate: string; name: string }) { if (!['admin', 'it_manager'].includes(actorRole)) throw new Error('Only administrators may manage holidays'); if (!/^\d{4}-\d{2}-\d{2}$/.test(input.holidayDate) || !input.name.trim()) throw new Error('Holiday date and name are required'); const policy = (await getDb().select({ id: slaPolicies.id }).from(slaPolicies).where(and(eq(slaPolicies.id, input.policyId), eq(slaPolicies.companyId, companyId))))[0]; if (!policy) throw new Error('SLA policy not found'); return getDb().insert(slaHolidays).values({ companyId, policyId: input.policyId, holidayDate: input.holidayDate, name: input.name.trim() }).returning(); }
export async function listHolidays(companyId: string, actorRole: Role, policyId: string) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view SLA holidays'); return getDb().select().from(slaHolidays).where(and(eq(slaHolidays.companyId, companyId), eq(slaHolidays.policyId, policyId))).orderBy(asc(slaHolidays.holidayDate)); }
export async function listSlaQueue(companyId: string) { return getDb().select({ ticket: tickets, snapshot: ticketSlaSnapshots }).from(ticketSlaSnapshots).innerJoin(tickets, eq(tickets.id, ticketSlaSnapshots.ticketId)).where(eq(tickets.companyId, companyId)).orderBy(asc(ticketSlaSnapshots.resolutionBreached), asc(tickets.createdAt)); }

export async function listRoutingRules(companyId: string, actorRole: Role) { if (!staffRoles.includes(actorRole)) throw new ForbiddenError('Only IT staff may view routing rules'); return getDb().select().from(routingRules).where(eq(routingRules.companyId, companyId)).orderBy(asc(routingRules.sortOrder)); }
export async function routeTicket(tx: DatabaseExecutor, companyId: string, ticket: Pick<typeof tickets.$inferSelect, 'priority' | 'assigneeId'>) {
  const rules = await tx.select().from(routingRules).where(and(eq(routingRules.companyId, companyId), eq(routingRules.active, true))).orderBy(asc(routingRules.sortOrder));
  const rule = rules.find((r) => !r.priority || r.priority === ticket.priority); if (!rule) return ticket.assigneeId;
  const assignable = and(eq(memberships.companyId, companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, staffRoles));
  if (rule.targetAssigneeId) { const member = (await tx.select({ membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(assignable, eq(memberships.userId, rule.targetAssigneeId))))[0]; if (member) return rule.targetAssigneeId; }
  if (rule.targetGroupId) { const member = (await tx.select({ membership: memberships }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(assignable, eq(memberships.groupId, rule.targetGroupId))).orderBy(asc(memberships.userId)).limit(1))[0]; if (member) return member.membership.userId; }
  return ticket.assigneeId;
}

export async function enqueueSlaEvent(companyId: string, ticketId: string, snapshotId: string, eventType: string, dueAt: Date, eventKey: string, details: Record<string, unknown> = {}) {
  return getDb().insert(slaEvents).values({ companyId, ticketId, snapshotId, eventType, dueAt, eventKey, details }).onConflictDoNothing({ target: [slaEvents.companyId, slaEvents.eventKey] }).returning();
}
export async function processSlaEvent(companyId: string, eventId: string) { const [event] = await getDb().update(slaEvents).set({ status: 'processed', processedAt: new Date() }).where(and(eq(slaEvents.id, eventId), eq(slaEvents.companyId, companyId), eq(slaEvents.status, 'pending'))).returning(); return event ?? null; }

export async function getTicketSla(companyId: string, actorUserId: string, actorRole: Role, ticketId: string) { const ticket = await ticketFor(getDb(), companyId, ticketId); if (!staffRoles.includes(actorRole) && ticket.requesterId !== actorUserId) throw new Error('Ticket not found'); return (await getDb().select({ snapshot: ticketSlaSnapshots, policy: slaPolicies }).from(ticketSlaSnapshots).innerJoin(slaPolicies, eq(slaPolicies.id, ticketSlaSnapshots.policyId)).where(and(eq(ticketSlaSnapshots.companyId, companyId), eq(ticketSlaSnapshots.ticketId, ticketId))))[0] ?? null; }

