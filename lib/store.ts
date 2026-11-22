import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Role = "admin" | "it_manager" | "technician" | "requester" | "approver";
export type TicketStatus = "open" | "in_progress" | "pending" | "resolved" | "closed" | "cancelled";
export type Priority = "P1" | "P2" | "P3" | "P4";

export interface Company { id: string; name: string; createdAt: string; timezone: string; workingHours: { start: string; end: string; days: number[] }; holidays: string[]; }
export interface User { id: string; companyId: string; name: string; email: string; role: Role; department?: string; site?: string; active: boolean; passwordHash: string; createdAt: string; }
export interface Session { token: string; userId: string; companyId: string; createdAt: string; expiresAt: string; revokedAt?: string; lastSeenAt: string; }
export interface Ticket { id: string; companyId: string; number: number; requesterId: string; assigneeId?: string; subject: string; description: string; type: "incident" | "request"; status: TicketStatus; priority: Priority; impact: "low" | "medium" | "high"; urgency: "low" | "medium" | "high"; category?: string; serviceId?: string; parentId?: string; majorIncidentId?: string; sla: { firstResponseTargetMinutes: number; resolutionTargetMinutes: number; firstResponseAt?: string; resolutionDueAt: string; pausedMinutes: number; pausedAt?: string; breached: boolean }; tags: string[]; createdAt: string; updatedAt: string; resolvedAt?: string; closedAt?: string; resolution?: string; }
export interface Comment { id: string; companyId: string; ticketId: string; authorId: string; body: string; visibility: "public" | "private"; createdAt: string; }
export interface Attachment { id: string; companyId: string; ticketId: string; name: string; mimeType: string; bytes: number; checksum: string; dataBase64: string; visibility: "public" | "private"; uploadedBy: string; createdAt: string; }
export interface CatalogRequest { id: string; companyId: string; requesterId: string; kind: "laptop" | "software" | "starter" | "leaver"; title: string; details: Record<string, unknown>; status: "draft" | "pending_approval" | "approved" | "rejected" | "cancelled" | "fulfilled"; revision: number; approvals: Approval[]; tasks: Task[]; createdAt: string; updatedAt: string; }
export interface Approval { id: string; step: number; approverId: string; role: "manager" | "service_owner"; state: "pending" | "approved" | "rejected"; decidedAt?: string; note?: string; revision: number; }
export interface Task { id: string; title: string; state: "open" | "done"; assigneeId?: string; completedAt?: string; }
export interface Asset { id: string; companyId: string; assetTag: string; kind: string; name: string; serial?: string; status: "in_stock" | "assigned" | "returned" | "retired"; custodianId?: string; site?: string; warrantyUntil?: string; licenseSeats?: number; createdAt: string; updatedAt: string; }
export interface AssetEvent { id: string; assetId: string; companyId: string; action: "created" | "assigned" | "returned" | "transferred" | "retired"; fromUserId?: string; toUserId?: string; actorId: string; note?: string; createdAt: string; }
export interface Problem { id: string; companyId: string; title: string; description: string; ownerId?: string; rootCause?: string; workaround?: string; knownError?: string; resolution?: string; status: "open" | "known_error" | "resolved" | "closed"; relatedTicketIds: string[]; createdAt: string; updatedAt: string; }
export interface Change { id: string; companyId: string; title: string; type: "standard" | "normal" | "emergency"; risk: "low" | "medium" | "high"; serviceId?: string; assetIds: string[]; implementationPlan: string; testPlan: string; rollbackPlan: string; scheduledStart?: string; scheduledEnd?: string; outcome?: string; status: "draft" | "awaiting_approval" | "approved" | "scheduled" | "implemented" | "rolled_back" | "cancelled"; approvals: Approval[]; revision: number; createdAt: string; updatedAt: string; }
export interface KnowledgeArticle { id: string; companyId: string; title: string; body: string; visibility: "employee" | "it"; ownerId: string; status: "draft" | "published" | "archived"; reviewAt?: string; createdAt: string; updatedAt: string; }
export interface AuditEvent { id: string; companyId: string; actorId?: string; action: string; entityType: string; entityId: string; data: Record<string, unknown>; createdAt: string; }
export interface Job { id: string; companyId: string; kind: "email" | "inbound_email" | "backup" | "reminder" | "sla"; payload: Record<string, unknown>; state: "queued" | "running" | "succeeded" | "blocked" | "failed"; attempts: number; nextAttemptAt: string; lastError?: string; idempotencyKey: string; createdAt: string; updatedAt: string; }
export interface ImportBatch { id: string; companyId: string; kind: "employees" | "assets"; status: "preview" | "applied" | "failed"; headers: string[]; rows: Array<Record<string, string>>; errors: Array<{ row: number; message: string }>; createdAt: string; }
export interface Backup { id: string; companyId: string; status: "created" | "blocked"; provider: string; checksum: string; byteLength: number; snapshot: string; createdAt: string; }
export interface State { version: 1; companies: Company[]; users: User[]; sessions: Session[]; tickets: Ticket[]; comments: Comment[]; attachments: Attachment[]; catalogRequests: CatalogRequest[]; assets: Asset[]; assetEvents: AssetEvent[]; problems: Problem[]; changes: Change[]; knowledge: KnowledgeArticle[]; auditEvents: AuditEvent[]; jobs: Job[]; imports: ImportBatch[]; backups: Backup[]; idempotency: Record<string, string>; }

let root = process.env.RELAY_DATA_DIR || join(process.cwd(), ".data");
let queue: Promise<unknown> = Promise.resolve();

export function configureStore(dataDir: string) { root = dataDir; }
const stateFile = () => join(root, "state.json");
const now = () => new Date().toISOString();
export const makeId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "")}`;

function emptyState(): State {
  return { version: 1, companies: [], users: [], sessions: [], tickets: [], comments: [], attachments: [], catalogRequests: [], assets: [], assetEvents: [], problems: [], changes: [], knowledge: [], auditEvents: [], jobs: [], imports: [], backups: [], idempotency: {} };
}

export async function readState(): Promise<State> {
  await mkdir(root, { recursive: true });
  try { const state = { ...emptyState(), ...JSON.parse(await readFile(stateFile(), "utf8")) } as State; state.attachments ||= []; return state; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { const state = emptyState(); await writeAtomic(state); return state; } throw error; }
}

async function writeAtomic(state: State) {
  await mkdir(root, { recursive: true });
  const temp = `${stateFile()}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temp, stateFile());
}

export async function mutateState<T>(mutator: (state: State) => T | Promise<T>): Promise<T> {
  const previous = queue;
  let resolveQueue!: () => void;
  queue = new Promise<void>((resolve) => { resolveQueue = resolve; });
  await previous;
  try { const state = await readState(); const result = await mutator(state); await writeAtomic(state); return result; }
  finally { resolveQueue(); }
}

export async function resetStore() { await rm(root, { recursive: true, force: true }); await mkdir(root, { recursive: true }); }

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")) { return `scrypt$${salt}$${scryptSync(password, salt, 32).toString("hex")}`; }
export function verifyPassword(password: string, encoded: string) { const [, salt, expected] = encoded.split("$"); if (!salt || !expected) return false; const actual = scryptSync(password, salt, 32); const target = Buffer.from(expected, "hex"); return target.length === actual.length && timingSafeEqual(actual, target); }

export async function bootstrapCompany(input: { companyName: string; name: string; email: string; password: string }) {
  return mutateState((state) => {
    if (state.companies.length) throw new Error("A company is already configured");
    if (!input.companyName.trim() || !input.name.trim() || !/^\S+@\S+\.\S+$/.test(input.email) || input.password.length < 10) throw new Error("Company, name, valid email, and a 10-character password are required");
    const company: Company = { id: makeId("co"), name: input.companyName.trim(), createdAt: now(), timezone: "UTC", workingHours: { start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5] }, holidays: [] };
    const user: User = { id: makeId("usr"), companyId: company.id, name: input.name.trim(), email: input.email.trim().toLowerCase(), role: "admin", active: true, passwordHash: hashPassword(input.password), createdAt: now() };
    state.companies.push(company); state.users.push(user); state.auditEvents.push({ id: makeId("aud"), companyId: company.id, actorId: user.id, action: "company.created", entityType: "company", entityId: company.id, data: {}, createdAt: now() });
    return { company, user };
  });
}

export async function authenticate(email: string, password: string) {
  const state = await readState(); const user = state.users.find((item) => item.email === email.trim().toLowerCase() && item.active);
  return user && verifyPassword(password, user.passwordHash) ? user : null;
}

export async function createSession(userId: string, ttlMs = 1000 * 60 * 60 * 12) {
  return mutateState((state) => { const user = state.users.find((item) => item.id === userId && item.active); if (!user) throw new Error("User not found"); const session: Session = { token: randomBytes(32).toString("base64url"), userId, companyId: user.companyId, createdAt: now(), expiresAt: new Date(Date.now() + ttlMs).toISOString(), lastSeenAt: now() }; state.sessions = state.sessions.filter((item) => item.expiresAt > now() && !item.revokedAt); state.sessions.push(session); return session; });
}

export async function getSession(token: string) { const state = await readState(); const session = state.sessions.find((item) => item.token === token && !item.revokedAt && item.expiresAt > now()); if (!session) return null; const user = state.users.find((item) => item.id === session.userId && item.active); return user ? { session, user } : null; }

export async function revokeSession(token: string) { return mutateState((state) => { const session = state.sessions.find((item) => item.token === token); if (session) session.revokedAt = now(); }); }
export async function setUserPassword(userId: string, password: string) { return mutateState((state) => { const user = state.users.find((item) => item.id === userId && item.active); if (!user || password.length < 10) throw new Error("A 10-character password is required"); user.passwordHash = hashPassword(password); for (const session of state.sessions.filter((item) => item.userId === user.id)) session.revokedAt = now(); }); }

export function calculateWorkingDueAt(company: Company, start: string | Date, minutes: number) {
  const cursor = new Date(start); let remaining = Math.max(0, minutes); const [startHour, startMinute] = company.workingHours.start.split(":").map(Number); const [endHour, endMinute] = company.workingHours.end.split(":").map(Number); const workStart = startHour * 60 + startMinute; const workEnd = endHour * 60 + endMinute;
  while (remaining > 0) { const day = cursor.getUTCDay() || 7; const dateKey = cursor.toISOString().slice(0, 10); const minute = cursor.getUTCHours() * 60 + cursor.getUTCMinutes(); if (!company.workingHours.days.includes(day) || company.holidays.includes(dateKey) || minute >= workEnd) { cursor.setUTCDate(cursor.getUTCDate() + 1); cursor.setUTCHours(startHour, startMinute, 0, 0); continue; } if (minute < workStart) cursor.setUTCHours(startHour, startMinute, 0, 0); const available = Math.max(0, workEnd - (cursor.getUTCHours() * 60 + cursor.getUTCMinutes())); const consumed = Math.min(remaining, available); cursor.setUTCMinutes(cursor.getUTCMinutes() + consumed); remaining -= consumed; if (remaining > 0) { cursor.setUTCDate(cursor.getUTCDate() + 1); cursor.setUTCHours(startHour, startMinute, 0, 0); } }
  return cursor.toISOString();
}

const slaMinutes = (priority: Priority) => priority === "P1" ? 60 : priority === "P2" ? 240 : priority === "P3" ? 1440 : 2880;
export async function createTicket(input: { companyId: string; requesterId: string; subject: string; description: string; type: "incident" | "request"; idempotencyKey?: string; priority?: Priority; impact?: Ticket["impact"]; urgency?: Ticket["urgency"]; category?: string }) {
  return mutateState((state) => {
    const idem = input.idempotencyKey && state.idempotency[`ticket:create:${input.companyId}:${input.idempotencyKey}`]; if (idem) return state.tickets.find((ticket) => ticket.id === idem)!;
    const created = now(); const priority = input.priority || "P3"; const company = state.companies.find((item) => item.id === input.companyId); if (!company) throw new Error("Company not found"); const ticket: Ticket = { id: makeId("tic"), companyId: input.companyId, number: (state.tickets.filter((item) => item.companyId === input.companyId).sort((a, b) => b.number - a.number)[0]?.number || 1000) + 1, requesterId: input.requesterId, subject: input.subject.trim(), description: input.description.trim(), type: input.type, status: "open", priority, impact: input.impact || "medium", urgency: input.urgency || "medium", category: input.category, sla: { firstResponseTargetMinutes: priority === "P1" ? 30 : priority === "P2" ? 120 : 480, resolutionTargetMinutes: slaMinutes(priority), resolutionDueAt: calculateWorkingDueAt(company, created, slaMinutes(priority)), pausedMinutes: 0, breached: false }, tags: [], createdAt: created, updatedAt: created };
    state.tickets.push(ticket); state.auditEvents.push({ id: makeId("aud"), companyId: input.companyId, actorId: input.requesterId, action: "ticket.created", entityType: "ticket", entityId: ticket.id, data: { number: ticket.number }, createdAt: created }); if (input.idempotencyKey) state.idempotency[`ticket:create:${input.companyId}:${input.idempotencyKey}`] = ticket.id; return ticket;
  });
}

export function userCanAccessCompany(user: User, companyId: string) { return user.companyId === companyId && user.active; }
export function canOperate(user: User) { return ["admin", "it_manager", "technician", "approver"].includes(user.role); }
