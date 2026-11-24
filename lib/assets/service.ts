import { createHash } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assetHistory, assetImports, assets, deliveryJobs, memberships, services, sites, users } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, optionalRecord, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';

const managers: Role[] = ['admin', 'it_manager', 'technician'];
const textValue = (value: unknown, field: string, max = 300) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} is required`); return value.trim(); };
export function validateAssetInput(input: { assetTag: unknown; type: unknown; name: unknown; status?: unknown; serialNumber?: unknown }) { const assetTag = textValue(input.assetTag, 'Asset tag'); if (/^[=+\-@]/.test(assetTag)) throw new Error('Asset tag contains an unsafe value'); const name = textValue(input.name, 'Asset name'); if (input.type !== 'equipment' && input.type !== 'license') throw new Error('Invalid asset type'); const status = input.status ?? 'in_stock'; const validStatus = enumValue(status, assets.status.enumValues); const serialNumber = input.serialNumber == null || input.serialNumber === '' ? null : textValue(input.serialNumber, 'Serial number'); return { assetTag, name, type: input.type as 'equipment' | 'license', status: validStatus, serialNumber }; }
async function companyUser(tx: DatabaseExecutor, companyId: string, userId: string) { const row = (await tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))))[0]; if (!row) throw new Error('User is not active in this company'); return row; }
async function assetFor(tx: DatabaseExecutor, companyId: string, assetId: string) { const row = (await tx.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId))).for('update'))[0]; if (!row) throw new Error('Asset not found'); return row; }
export async function listAssets(companyId: string, actorUserId: string, actorRole: Role) { return getDb().select().from(assets).where(and(eq(assets.companyId, companyId), managers.includes(actorRole) ? undefined : eq(assets.custodianId, actorUserId))).orderBy(asc(assets.assetTag)); }
export async function listServices(companyId: string, actorRole: Role) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may view services'); return getDb().select().from(services).where(eq(services.companyId, companyId)).orderBy(asc(services.name)); }
export async function createService(companyId: string, actorRole: Role, input: { name: unknown; description: unknown; ownerId?: string | null }) { if (!managers.includes(actorRole)) throw new Error('Only IT staff may manage services'); const name = textValue(input.name, 'Service name'); const description = textValue(input.description, 'Service description', 5000); if (input.ownerId) await companyUser(getDb(), companyId, input.ownerId); return getDb().insert(services).values({ companyId, name, description, ownerId: input.ownerId ?? null }).returning(); }
export async function createAsset(companyId: string, actorRole: Role, input: Record<string, unknown>) { if (!managers.includes(actorRole)) throw new Error('Only IT staff may manage assets'); const db = getDb(); const clean = validateAssetInput({ assetTag: input.assetTag, type: input.type, name: input.name, status: input.status, serialNumber: input.serialNumber }); const custodianId = optionalString(input.custodianId) ?? null; const siteId = optionalString(input.siteId) ?? null; const serviceId = optionalString(input.serviceId) ?? null; if (custodianId) await companyUser(db, companyId, custodianId); if (siteId && !(await db.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), eq(sites.companyId, companyId)))).length) throw new Error('Site not found'); if (serviceId && !(await db.select({ id: services.id }).from(services).where(and(eq(services.id, serviceId), eq(services.companyId, companyId)))).length) throw new Error('Service not found'); return db.insert(assets).values({ companyId, ...clean, custodianId, siteId, serviceId, warrantyExpires: optionalString(input.warrantyExpires) ?? null, renewalDate: optionalString(input.renewalDate) ?? null, metadata: optionalRecord(input.metadata) ?? {} }).returning(); }
export async function transferAsset(companyId: string, actorUserId: string, actorRole: Role, assetId: string, toCustodianId: string | null, expectedCustodianId: string | null) { if (!managers.includes(actorRole)) throw new Error('Only IT staff may transfer assets'); if (expectedCustodianId === undefined) throw new Error('Expected custodian is required'); return getDb().transaction(async (tx) => { const asset = await assetFor(tx, companyId, assetId); if (asset.custodianId !== expectedCustodianId) throw new ConflictError('Asset custody changed; reload before retrying'); if (toCustodianId && !['in_stock', 'assigned'].includes(asset.status)) throw new ConflictError(`Assets in ${asset.status} cannot be assigned`); if (!toCustodianId && asset.status !== 'assigned') throw new ConflictError('Only assigned assets can be returned'); if (toCustodianId) await companyUser(tx, companyId, toCustodianId); const [updated] = await tx.update(assets).set({ custodianId: toCustodianId, status: toCustodianId ? 'assigned' : 'in_stock', updatedAt: new Date() }).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId), expectedCustodianId === null ? isNull(assets.custodianId) : eq(assets.custodianId, expectedCustodianId))).returning(); if (!updated) throw new ConflictError('Asset custody changed; reload before retrying'); await tx.insert(assetHistory).values({ companyId, assetId, actorUserId, action: toCustodianId ? (asset.custodianId ? 'transfer' : 'assign') : 'return', fromCustodianId: asset.custodianId, toCustodianId, details: {} }); return updated; }); }
export function parseAssetCsv(csv: string, allowRowErrors = false) {
  if (Buffer.byteLength(csv) > 1024 * 1024) throw new Error('CSV must be at most 1 MB');
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false; let closed = false;
  for (let i = csv.charCodeAt(0) === 0xfeff ? 1 : 0; i < csv.length; i++) { const c = csv[i];
    if (quoted) { if (c === '"') { if (csv[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } } else field += c; continue; }
    if (c === '"') { if (field || closed) throw new Error('Unexpected quote'); quoted = true; continue; }
    if (c === ',' || c === '\n' || c === '\r') { row.push(field); field = ''; closed = false; if (c !== ',') { if (c === '\r' && csv[i + 1] === '\n') i++; rows.push(row); row = []; if (rows.length > 1001) throw new Error('Import at most 1000 assets'); } continue; }
    if (closed) throw new Error('Unexpected text after quoted field'); field += c;
  }
  if (quoted) throw new Error('Unclosed quoted field'); if (field || row.length || closed) { row.push(field); rows.push(row); }
  if (!rows.length) throw new Error('CSV is empty'); const headers = rows.shift()!.map((value) => value.trim()); const expected = ['assetTag', 'type', 'name'];
  if (headers.join(',') !== expected.join(',')) throw new Error('CSV headers must be assetTag,type,name');
  const parsed = rows.filter((values) => values.some((value) => value !== '')).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])) as { assetTag: string; type: string; name: string });
  if (!allowRowErrors && parsed.some((values) => Object.values(values).some((value) => /^[=+\-@\t\r]/.test(value)))) throw new Error('CSV contains invalid values');
  return parsed;
}
const safeCell = (value: unknown) => `"${String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
export function formatAssetCsv(rows: Array<Record<string, unknown>>) {
  return `\uFEFF${[['assetTag','type','name','serialNumber','status','custodianId','serviceId','warrantyExpires','renewalDate'], ...rows.map((asset) => ['assetTag','type','name','serialNumber','status','custodianId','serviceId','warrantyExpires','renewalDate'].map((key) => asset[key]))].map((row) => row.map(safeCell).join(',')).join('\r\n')}`;
}
export async function exportAssets(companyId: string, actorRole: Role) {
  if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may export assets');
  const rows = await getDb().select().from(assets).where(eq(assets.companyId, companyId)).orderBy(asc(assets.assetTag));
  return formatAssetCsv(rows);
}
export async function importAssets(companyId: string, actorUserId: string, actorRole: Role, input: { csv: string; idempotencyKey: string; apply?: boolean }) {
  if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may import assets');
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error('Import idempotency key is required');
  const parsed = parseAssetCsv(input.csv, true); const sha256 = createHash('sha256').update(input.csv).digest('hex');
  return getDb().transaction(async (tx) => {
    let batch = (await tx.select().from(assetImports).where(and(eq(assetImports.companyId, companyId), eq(assetImports.idempotencyKey, input.idempotencyKey))).for('update'))[0];
    if (batch && batch.sha256 !== sha256) throw new ConflictError('Import key was already used for different CSV content');
    if (!batch) {
      const tags = new Set<string>(); const rows = [];
      for (let index = 0; index < parsed.length; index++) { const values = parsed[index]!; const errors: string[] = [];
        try { validateAssetInput(values); } catch (error) { errors.push(error instanceof Error ? error.message : 'Invalid asset'); }
        const tag = values.assetTag.trim(); const duplicate = tags.has(tag) || Boolean((await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.companyId, companyId), eq(assets.assetTag, tag))))[0]); if (tags.has(tag)) errors.push('Duplicate asset tag in file'); else if (duplicate) errors.push('Asset tag already exists'); tags.add(tag);
        rows.push({ row: index + 2, values, errors, duplicate });
      }
      const [created] = await tx.insert(assetImports).values({ companyId, actorUserId, idempotencyKey: input.idempotencyKey, sha256, rows }).returning(); batch = created;
    }
    if (input.apply && !batch.appliedAt) {
      if (batch.rows.some((item) => item.errors.length)) throw new Error('Fix import row errors before applying');
      for (const item of batch.rows) {
        const exists = (await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.companyId, companyId), eq(assets.assetTag, item.values.assetTag))).for('update'))[0];
        if (exists) throw new ConflictError(`Asset tag ${item.values.assetTag} already exists`);
        const clean = validateAssetInput(item.values as { assetTag: string; type: string; name: string }); await tx.insert(assets).values({ companyId, ...clean, metadata: {} });
      }
      const [applied] = await tx.update(assetImports).set({ appliedAt: new Date() }).where(eq(assetImports.id, batch.id)).returning(); batch = applied;
    }
    return { importId: batch.id, applied: Boolean(batch.appliedAt), rows: batch.rows };
  });
}
export async function enqueueAssetAlerts(companyId: string, now = new Date()) {
  return getDb().transaction(async (tx) => {
    const due = await tx.select().from(assets).where(and(eq(assets.companyId, companyId)));
    let queued = 0;
    for (const asset of due) for (const [kind, value] of [['warranty', asset.warrantyExpires], ['renewal', asset.renewalDate]] as const) {
      if (!value) continue; const date = String(value).slice(0, 10); const dueDate = new Date(`${date}T00:00:00Z`); if (dueDate > now) continue;
      const inserted = await tx.insert(deliveryJobs).values({ companyId, kind: `asset.${kind}`, eventKey: `asset:${asset.id}:${kind}:${date}`, payload: JSON.stringify({ assetId: asset.id, assetTag: asset.assetTag, kind, date }) }).onConflictDoNothing({ target: [deliveryJobs.companyId, deliveryJobs.eventKey] }).returning(); queued += inserted.length;
    }
    return queued;
  });
}
