import { createHash } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assetHistory, assetImports, assets, memberships, services, sites, users } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, optionalRecord, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
import { csvRow, parseCsv } from '../csv.ts';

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
  const rows = parseCsv(csv.replace(/^\uFEFF/, ''));
  if (!rows.length) throw new Error('CSV is empty');
  const headers = rows.shift()!.map((value) => value.trim());
  const allowed = ['assetTag', 'type', 'name', 'serialNumber', 'status', 'custodianId', 'serviceId', 'warrantyExpires', 'renewalDate'];
  if (headers.slice(0, 3).join(',') !== 'assetTag,type,name' || headers.some((header) => !allowed.includes(header)) || new Set(headers).size !== headers.length) throw new Error('CSV headers must start with assetTag,type,name and contain supported columns only');
  return rows.filter((values) => values.some((value) => value.trim())).map((raw) => {
    const values = Object.fromEntries(headers.map((header, index) => [header, (raw[index] ?? '').trim()]));
    const errors: string[] = [];
    if (raw.some((value) => /^\s*[=+\-@]/.test(value))) errors.push('Contains a formula-like value');
    if (raw.length !== headers.length) errors.push('Wrong number of columns');
    if (!allowRowErrors && errors.length) throw new Error(errors.join('; '));
    return allowRowErrors ? { ...values, __errors: errors } : values;
  });
}
const assetColumns = ['assetTag','type','name','serialNumber','status','custodianId','serviceId','warrantyExpires','renewalDate'];
export function formatAssetCsv(rows: Array<Record<string, unknown>>, columns: string[] = assetColumns) {
  if (!columns.length || columns.some((column) => !assetColumns.includes(column)) || new Set(columns).size !== columns.length) throw new Error('Invalid asset export columns');
  return `\uFEFF${[csvRow(columns), ...rows.map((asset) => csvRow(columns.map((key) => asset[key])))].join('\r\n')}`;
}
export async function exportAssets(companyId: string, actorRole: Role, columns?: string[]) {
  if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may export assets');
  const rows = await getDb().select().from(assets).where(eq(assets.companyId, companyId)).orderBy(asc(assets.assetTag));
  return formatAssetCsv(rows, columns);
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
      for (let index = 0; index < parsed.length; index++) { const values = parsed[index]!; const errors: string[] = [...((values as typeof values & { __errors?: string[] }).__errors ?? [])]; delete (values as typeof values & { __errors?: string[] }).__errors;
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
        const clean = validateAssetInput(item.values as { assetTag: string; type: string; name: string; status?: string; serialNumber?: string });
        const [created] = await tx.insert(assets).values({ companyId, ...clean, custodianId: item.values.custodianId || null, serviceId: item.values.serviceId || null, warrantyExpires: item.values.warrantyExpires || null, renewalDate: item.values.renewalDate || null, metadata: {} }).returning();
        await tx.insert(assetHistory).values({ companyId, assetId: created.id, actorUserId, action: 'import', fromCustodianId: null, toCustodianId: created.custodianId, details: { importId: batch.id } });
      }
      const [applied] = await tx.update(assetImports).set({ appliedAt: new Date() }).where(eq(assetImports.id, batch.id)).returning(); batch = applied;
    }
    return { importId: batch.id, applied: Boolean(batch.appliedAt), rows: batch.rows };
  });
}
