import { and, asc, eq } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { peopleAudit, problemAudit, problemTickets, problems } from '../../db/schema.ts';
import { visibleTicket } from '../tickets/access.ts';
import type { Role } from '../auth/authorization.ts';
import { ConflictError, ForbiddenError, NotFoundError } from '../validation.ts';
import { assertActiveStaff } from '../people/staff.ts';
const staff: Role[] = ['admin', 'it_manager', 'technician'];
const required = (v: unknown, field: string) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${field} is required`); return v.trim(); };
async function problemFor(tx: DatabaseExecutor, companyId: string, problemId: string) { const row = (await tx.select().from(problems).where(and(eq(problems.id, problemId), eq(problems.companyId, companyId))))[0]; if (!row) throw new NotFoundError('Problem not found'); return row; }
export async function listProblems(companyId: string, actorRole: Role) { if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may view problems'); return getDb().select().from(problems).where(eq(problems.companyId, companyId)).orderBy(asc(problems.createdAt)); }
export async function getProblem(companyId: string, actorUserId: string, actorRole: Role, problemId: string) {
  const db = getDb(); const problem = await problemFor(db, companyId, problemId);
  const linked = await db.select({ ticketId: problemTickets.ticketId }).from(problemTickets).where(eq(problemTickets.problemId, problemId));
  const visible = [];
  for (const link of linked) { try { const ticket = await visibleTicket(db, companyId, actorUserId, actorRole, link.ticketId); visible.push({ id: ticket.id, subject: ticket.subject, status: ticket.status }); } catch { /* Hidden tickets are omitted without exposing identifiers or counts. */ } }
  if (!staff.includes(actorRole) && visible.length === 0) throw new NotFoundError('Problem not found');
  const rows = await db.select().from(problemAudit).where(and(eq(problemAudit.companyId, companyId), eq(problemAudit.problemId, problemId))).orderBy(asc(problemAudit.createdAt));
  const visibleIds = new Set(visible.map((ticket) => ticket.id));
  const history = rows.filter((row) => { const ticketId = typeof row.details.ticketId === 'string' ? row.details.ticketId : null; return ticketId ? visibleIds.has(ticketId) : staff.includes(actorRole); });
  const safeProblem = staff.includes(actorRole) ? problem : { id: problem.id, number: problem.number, title: problem.title, status: problem.status, workaround: problem.workaround };
  return { problem: safeProblem, tickets: visible, history };
}
export async function createProblem(companyId: string, actorUserId: string, actorRole: Role, input: { number: string; title: string; description: string; ownerId?: string | null }) {
  if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage problems');
  return getDb().transaction(async (tx) => {
    if (input.ownerId) await assertActiveStaff(tx, companyId, input.ownerId, 'Problem owner');
    const [created] = await tx.insert(problems).values({
      companyId,
      number: required(input.number, 'Problem number'),
      title: required(input.title, 'Problem title'),
      description: required(input.description, 'Problem description'),
      ownerId: input.ownerId ?? null,
    }).returning();
    await tx.insert(problemAudit).values({ companyId, problemId: created.id, actorUserId, action: 'problem.created', details: {} });
    if (created.ownerId) await tx.insert(peopleAudit).values({
      companyId, actorUserId, targetUserId: created.ownerId, action: 'problem.owner_verified', details: { problemId: created.id },
    });
    return created;
  });
}

export async function updateProblem(companyId: string, actorUserId: string, actorRole: Role, problemId: string, input: Partial<{ version: number; status: 'draft' | 'open' | 'known_error' | 'resolved' | 'closed'; rootCause: string; workaround: string; knownError: string; resolution: string; ownerId: string | null }>) {
  if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage problems');
  const version = input.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) throw new Error('Problem version is required');
  return getDb().transaction(async (tx) => {
    const current = await problemFor(tx, companyId, problemId);
    if (current.version !== version) throw new ConflictError('Problem was changed by someone else; reload before retrying');
    const reassignedOwner = input.ownerId && input.ownerId !== current.ownerId ? input.ownerId : undefined;
    if (reassignedOwner) await assertActiveStaff(tx, companyId, reassignedOwner, 'Problem owner');
    if (input.status === 'resolved' && !input.resolution) throw new Error('Resolution is required');
    const [updated] = await tx.update(problems)
      .set({ ...input, version: current.version + 1, updatedAt: new Date() })
      .where(and(eq(problems.id, problemId), eq(problems.companyId, companyId), eq(problems.version, version)))
      .returning();
    if (!updated) throw new ConflictError('Problem was changed by someone else; reload before retrying');
    await tx.insert(problemAudit).values({ companyId, problemId, actorUserId, action: 'problem.updated', details: input });
    if (reassignedOwner && updated.ownerId) await tx.insert(peopleAudit).values({
      companyId, actorUserId, targetUserId: updated.ownerId, action: 'problem.owner_verified', details: { problemId },
    });
    return updated;
  });
}

export async function linkProblemTicket(companyId: string, actorUserId: string, actorRole: Role, problemId: string, ticketId: string) { if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage problems'); return getDb().transaction(async (tx) => { await problemFor(tx, companyId, problemId); await visibleTicket(tx, companyId, actorUserId, actorRole, ticketId); const existing = (await tx.select().from(problemTickets).where(and(eq(problemTickets.problemId, problemId), eq(problemTickets.ticketId, ticketId))))[0]; if (existing) return existing; const [link] = await tx.insert(problemTickets).values({ problemId, ticketId }).returning(); await tx.insert(problemAudit).values({ companyId, problemId, actorUserId, action: 'problem.ticket_linked', details: { ticketId } }); return link; }); }
