import { createHash } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb, type DatabaseExecutor } from '../../db/client.ts';
import { assetHistory, assetImports, assets, memberships, services, sites, users } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, NotFoundError, optionalRecord, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
import { csvRow, parseCsv } from '../csv.ts';

const managers: Role[] = ['admin', 'it_manager', 'technician'];
const textValue = (value: unknown, field: string, max = 300) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} is required`); return value.trim(); };
export function validateAssetInput(input: Record<string, unknown>) { const assetTag = textValue(input.assetTag, 'Asset tag'); if (/^[=+\-@]/.test(assetTag)) throw new Error('Asset tag contains an unsafe value'); const name = textValue(input.name, 'Asset name'); if (input.type !== 'equipment' && input.type !== 'license') throw new Error('Invalid asset type'); const status = input.status ?? 'in_stock'; const validStatus = enumValue(status, assets.status.enumValues); const serialNumber = input.serialNumber == null || input.serialNumber === '' ? null : textValue(input.serialNumber, 'Serial number'); return { assetTag, name, type: input.type as 'equipment' | 'license', status: validStatus, serialNumber }; }
async function companyUser(tx: DatabaseExecutor, companyId: string, userId: string) { const row = (await tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true))))[0]; if (!row) throw new Error('User is not active in this company'); return row; }
async function assetFor(tx: DatabaseExecutor, companyId: string, assetId: string) { const row = (await tx.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId))).for('update'))[0]; if (!row) throw new NotFoundError('Asset not found'); return row; }
export async function listAssets(companyId: string, actorUserId: string, actorRole: Role) { return getDb().select().from(assets).where(and(eq(assets.companyId, companyId), managers.includes(actorRole) ? undefined : eq(assets.custodianId, actorUserId))).orderBy(asc(assets.assetTag)); }
export async function listServices(companyId: string, actorRole: Role) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may view services'); return getDb().select().from(services).where(eq(services.companyId, companyId)).orderBy(asc(services.name)); }
export async function listAssetSites(companyId: string, actorRole: Role) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may view sites'); return getDb().select().from(sites).where(eq(sites.companyId, companyId)).orderBy(asc(sites.name)); }
export async function createService(companyId: string, actorRole: Role, input: { name: unknown; description: unknown; ownerId?: string | null }) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage services'); const name = textValue(input.name, 'Service name'); const description = textValue(input.description, 'Service description', 5000); if (input.ownerId) await companyUser(getDb(), companyId, input.ownerId); return getDb().insert(services).values({ companyId, name, description, ownerId: input.ownerId ?? null }).returning(); }
function validDate(value: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value; }
export async function getAsset(companyId: string, actorUserId: string, actorRole: Role, assetId: string) { const db = getDb(); const [asset] = await db.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId), managers.includes(actorRole) ? undefined : eq(assets.custodianId, actorUserId))); if (!asset) throw new NotFoundError('Asset not found'); const history = await db.select().from(assetHistory).where(and(eq(assetHistory.assetId, assetId), eq(assetHistory.companyId, companyId))).orderBy(asc(assetHistory.createdAt), asc(assetHistory.id)); return { asset, history }; }
export async function updateAsset(companyId: string, actorUserId: string, actorRole: Role, assetId: string, input: Record<string, unknown>) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage assets'); if (!Number.isInteger(input.version)) throw new Error('Asset version is required'); return getDb().transaction(async (tx) => { const [asset] = await tx.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId))).for('update'); if (!asset) throw new NotFoundError('Asset not found'); if (asset.version !== input.version) throw new ConflictError('Asset was changed by someone else; reload before retrying'); const serviceId = input.serviceId === undefined ? asset.serviceId : optionalString(input.serviceId) ?? null; const siteId = input.siteId === undefined ? asset.siteId : optionalString(input.siteId) ?? null; if (serviceId && !(await tx.select({ id: services.id }).from(services).where(and(eq(services.id, serviceId), eq(services.companyId, companyId)))).length) throw new Error('Service not found'); if (siteId && !(await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), eq(sites.companyId, companyId)))).length) throw new Error('Site not found'); const warrantyExpires = input.warrantyExpires === undefined ? asset.warrantyExpires : optionalString(input.warrantyExpires) || null; const renewalDate = input.renewalDate === undefined ? asset.renewalDate : optionalString(input.renewalDate) || null; for (const [name, value] of [['Warranty expiry', warrantyExpires], ['Renewal date', renewalDate]] as const) if (value && !validDate(String(value))) throw new Error(`${name} must be a valid YYYY-MM-DD date`); const [updated] = await tx.update(assets).set({ serviceId, siteId, warrantyExpires, renewalDate, version: asset.version + 1, updatedAt: new Date() }).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId), eq(assets.version, Number(input.version)))).returning(); if (!updated) throw new ConflictError('Asset was changed by someone else; reload before retrying'); await tx.insert(assetHistory).values({ companyId, assetId, actorUserId, action: 'updated', fromCustodianId: asset.custodianId, toCustodianId: asset.custodianId, details: { serviceId, siteId, warrantyExpires, renewalDate } }); return updated; }); }
export async function createAsset(companyId: string, actorRole: Role, input: Record<string, unknown>) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage assets'); const db = getDb(); const clean = validateAssetInput({ assetTag: input.assetTag, type: input.type, name: input.name, status: input.status, serialNumber: input.serialNumber }); const custodianId = optionalString(input.custodianId) ?? null; const siteId = optionalString(input.siteId) ?? null; const serviceId = optionalString(input.serviceId) ?? null; if (custodianId) await companyUser(db, companyId, custodianId); if (siteId && !(await db.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), eq(sites.companyId, companyId)))).length) throw new Error('Site not found'); if (serviceId && !(await db.select({ id: services.id }).from(services).where(and(eq(services.id, serviceId), eq(services.companyId, companyId)))).length) throw new Error('Service not found'); return db.insert(assets).values({ companyId, ...clean, custodianId, siteId, serviceId, warrantyExpires: optionalString(input.warrantyExpires) ?? null, renewalDate: optionalString(input.renewalDate) ?? null, metadata: optionalRecord(input.metadata) ?? {} }).returning(); }
export async function transferAsset(companyId: string, actorUserId: string, actorRole: Role, assetId: string, toCustodianId: string | null, expectedCustodianId: string | null) { if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may transfer assets'); if (expectedCustodianId === undefined) throw new Error('Expected custodian is required'); return getDb().transaction(async (tx) => { const asset = await assetFor(tx, companyId, assetId); if (asset.custodianId !== expectedCustodianId) throw new ConflictError('Asset custody changed; reload before retrying'); if (toCustodianId && !['in_stock', 'assigned'].includes(asset.status)) throw new ConflictError(`Assets in ${asset.status} cannot be assigned`); if (!toCustodianId && asset.status !== 'assigned') throw new ConflictError('Only assigned assets can be returned'); if (toCustodianId) await companyUser(tx, companyId, toCustodianId); const [updated] = await tx.update(assets).set({ custodianId: toCustodianId, status: toCustodianId ? 'assigned' : 'in_stock', updatedAt: new Date() }).where(and(eq(assets.id, assetId), eq(assets.companyId, companyId), expectedCustodianId === null ? isNull(assets.custodianId) : eq(assets.custodianId, expectedCustodianId))).returning(); if (!updated) throw new ConflictError('Asset custody changed; reload before retrying'); await tx.insert(assetHistory).values({ companyId, assetId, actorUserId, action: toCustodianId ? (asset.custodianId ? 'transfer' : 'assign') : 'return', fromCustodianId: asset.custodianId, toCustodianId, details: {} }); return updated; }); }
export type AssetCsvRow = { assetTag: string; type: string; name: string } & Record<string, string>;
function parseRows(csv: string): { values: AssetCsvRow; errors: string[] }[] {
  const rows = parseCsv(csv.replace(/^\uFEFF/, ''));
  if (!rows.length) throw new Error('CSV is empty');
  const headers = rows.shift()!.map((value) => value.trim());
  const allowed = ['assetTag', 'type', 'name', 'serialNumber', 'status', 'custodianEmail', 'site', 'service', 'warrantyExpires', 'renewalDate'];
  if (headers.slice(0, 3).join(',') !== 'assetTag,type,name' || headers.some((header) => !allowed.includes(header)) || new Set(headers).size !== headers.length) throw new Error('CSV headers must start with assetTag,type,name and contain supported columns only');
  return rows.filter((values) => values.some((value) => value.trim())).map((raw) => {
    const values = Object.fromEntries(headers.map((header, index) => [header, (raw[index] ?? '').trim()])) as AssetCsvRow;
    const errors: string[] = [];
    if (raw.some((value) => /^(?:[\t\r]|\s*[=+\-@])/.test(value))) errors.push('Contains a formula-like value');
    if (raw.length !== headers.length) errors.push('Wrong number of columns');
    return { values, errors };
  });
}
export function parseAssetCsv(csv: string): AssetCsvRow[] {
  return parseRows(csv).map(({ values, errors }) => {
    if (errors.length) throw new Error(errors.join('; '));
    return values;
  });
}
export function parseAssetCsvRows(csv: string) { return parseRows(csv); }
const assetColumns = ['assetTag','type','name','serialNumber','status','custodianEmail','site','service','warrantyExpires','renewalDate'];
export function formatAssetCsv(rows: Array<Record<string, unknown>>, columns: string[] = assetColumns) {
  if (!columns.length || columns.some((column) => !assetColumns.includes(column)) || new Set(columns).size !== columns.length) throw new Error('Invalid asset export columns');
  return `\uFEFF${[csvRow(columns), ...rows.map((asset) => csvRow(columns.map((key) => asset[key])))].join('\r\n')}`;
}
export async function exportAssets(companyId: string, actorRole: Role, columns?: string[]) {
  if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may export assets');
  const db = getDb(); const rows = await db.select().from(assets).where(eq(assets.companyId, companyId)).orderBy(asc(assets.assetTag));
  const exportRows = [];
  for (const asset of rows) {
    const [custodian] = asset.custodianId ? await db.select({ email: users.email }).from(users).where(eq(users.id, asset.custodianId)) : [];
    const [site] = asset.siteId ? await db.select({ name: sites.name }).from(sites).where(and(eq(sites.id, asset.siteId), eq(sites.companyId, companyId))) : [];
    const [service] = asset.serviceId ? await db.select({ name: services.name }).from(services).where(and(eq(services.id, asset.serviceId), eq(services.companyId, companyId))) : [];
    exportRows.push({ ...asset, custodianEmail: custodian?.email, site: site?.name, service: service?.name });
  }
  return formatAssetCsv(exportRows, columns);
}
export async function importAssets(companyId: string, actorUserId: string, actorRole: Role, input: { csv: string; idempotencyKey: string; apply?: boolean }) {
  if (!managers.includes(actorRole)) throw new ForbiddenError('Only IT staff may import assets');
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error('Import idempotency key is required');
  const parsed = parseAssetCsvRows(input.csv); const sha256 = createHash('sha256').update(input.csv).digest('hex');
  return getDb().transaction(async (tx) => {
    let batch = (await tx.select().from(assetImports).where(and(eq(assetImports.companyId, companyId), eq(assetImports.idempotencyKey, input.idempotencyKey))).for('update'))[0];
    if (batch && batch.sha256 !== sha256) throw new ConflictError('Import key was already used for different CSV content');
    if (!batch) {
      const tags = new Set<string>(); const rows = [];
      for (const [index, item] of parsed.entries()) { const values = item.values; const errors = [...item.errors];
        try { validateAssetInput(values); } catch (error) { errors.push(error instanceof Error ? error.message : 'Invalid asset'); }
        for (const value of [values.warrantyExpires, values.renewalDate]) if (value && !validDate(value)) errors.push('Invalid date');
        let custodianId = '';
        if (values.custodianEmail) {
          const [member] = await tx.select({ userId: memberships.userId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(users.email, values.custodianEmail), eq(memberships.active, true), eq(users.active, true)));
          if (!member) errors.push('Custodian not found'); else custodianId = member.userId;
        }
        let siteId = ''; if (values.site) { const [site] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.companyId, companyId), eq(sites.name, values.site))); if (!site) errors.push('Site not found'); else siteId = site.id; }
        let serviceId = ''; if (values.service) { const [service] = await tx.select({ id: services.id }).from(services).where(and(eq(services.companyId, companyId), eq(services.name, values.service))); if (!service) errors.push('Service not found'); else serviceId = service.id; }
        if (values.status === 'assigned' && !custodianId) errors.push('Assigned assets require a custodian');
        if (custodianId && values.status !== 'assigned') errors.push('Custodian requires assigned status');
        values.custodianId = custodianId; values.siteId = siteId; values.serviceId = serviceId;
        const tag = values.assetTag.trim(); const duplicate = tags.has(tag) || Boolean((await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.companyId, companyId), eq(assets.assetTag, tag))))[0]); if (tags.has(tag)) errors.push('Duplicate asset tag in file'); else if (duplicate) errors.push('Asset tag already exists'); tags.add(tag);
        rows.push({ row: index + 2, values, errors, duplicate });
      }
      const [created] = await tx.insert(assetImports).values({ companyId, actorUserId, idempotencyKey: input.idempotencyKey, sha256, rows }).onConflictDoNothing({ target: [assetImports.companyId, assetImports.idempotencyKey] }).returning();
      batch = created ?? (await tx.select().from(assetImports).where(and(eq(assetImports.companyId, companyId), eq(assetImports.idempotencyKey, input.idempotencyKey))).for('update'))[0]!;
    }
    if (batch.sha256 !== sha256) throw new ConflictError('Import key was already used for different CSV content');
    if (input.apply && !batch.appliedAt) {
      if (batch.rows.some((item) => item.errors.length)) throw new Error('Fix import row errors before applying');
      for (const item of batch.rows) {
        const exists = (await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.companyId, companyId), eq(assets.assetTag, item.values.assetTag))).for('update'))[0];
        if (exists) throw new ConflictError(`Asset tag ${item.values.assetTag} already exists`);
        const values = item.values;
        const custodianId = values.custodianId || null; const siteId = values.siteId || null; const serviceId = values.serviceId || null;
        if (custodianId) await companyUser(tx, companyId, custodianId);
        if (siteId && !(await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.companyId, companyId), eq(sites.id, siteId)))).length) throw new Error('Site not found');
        if (serviceId && !(await tx.select({ id: services.id }).from(services).where(and(eq(services.companyId, companyId), eq(services.id, serviceId)))).length) throw new Error('Service not found');
        const clean = validateAssetInput(values);
        const [created] = await tx.insert(assets).values({ companyId, ...clean, custodianId, siteId, serviceId, warrantyExpires: values.warrantyExpires || null, renewalDate: values.renewalDate || null, metadata: {} }).returning();
        await tx.insert(assetHistory).values({ companyId, assetId: created.id, actorUserId, action: 'import', fromCustodianId: null, toCustodianId: created.custodianId, details: { importId: batch.id } });
      }
      const [applied] = await tx.update(assetImports).set({ appliedAt: new Date() }).where(eq(assetImports.id, batch.id)).returning(); batch = applied;
    }
    return { importId: batch.id, applied: Boolean(batch.appliedAt), rows: batch.rows };
  });
}
