import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { getDb, getSql } from '../../db/client.ts';
import { archivedTickets, attachmentBlobs, backupManifests, tickets } from '../../db/schema.ts';
import { hashPassword } from '../auth/crypto.ts';
import type { Role } from '../auth/authorization.ts';
import { ConflictError, ForbiddenError, NotFoundError } from '../validation.ts';
const staff = ['admin','it_manager'];
export function assertRecoveryRole(role: Role) { if (!staff.includes(role)) throw new ForbiddenError('Only administrators or IT managers may perform recovery actions'); }
function backupSigningKey() { const key=process.env.RELAY_BACKUP_SIGNING_KEY; if(!key||key.length<32)throw new Error('RELAY_BACKUP_SIGNING_KEY must be at least 32 characters'); return key; }
export function signBackupManifest(manifest: unknown) { return createHmac('sha256',backupSigningKey()).update(JSON.stringify(manifest)).digest('hex'); }
export function verifyBackupSignature(manifest: unknown, signature: string) { try { const expected=Buffer.from(signBackupManifest(manifest),'hex'); const received=Buffer.from(signature,'hex'); return received.length===expected.length&&timingSafeEqual(received,expected); } catch { return false; } }
export const checksum=signBackupManifest;
export const verifyChecksum=verifyBackupSignature;
export async function archiveTicket(companyId:string, ticketId:string, actorUserId:string, actorRole:Role, reason:string) { assertRecoveryRole(actorRole); if (!reason?.trim()) throw new Error('Archive reason is required'); return getDb().transaction(async tx => { const ticket=(await tx.select().from(tickets).where(and(eq(tickets.id,ticketId),eq(tickets.companyId,companyId))))[0]; if(!ticket) throw new NotFoundError('Ticket not found'); const active=(await tx.select().from(archivedTickets).where(and(eq(archivedTickets.ticketId,ticketId),isNull(archivedTickets.restoredAt))))[0]; if(active) throw new ConflictError('Ticket is already archived'); const [row]=await tx.insert(archivedTickets).values({companyId,ticketId,archivedBy:actorUserId,reason:reason.trim()}).returning(); return row; }); }
export async function restoreTicket(companyId:string, ticketId:string, actorUserId:string, actorRole:Role) { assertRecoveryRole(actorRole); const [row]=await getDb().update(archivedTickets).set({restoredAt:new Date(),restoredBy:actorUserId}).where(and(eq(archivedTickets.companyId,companyId),eq(archivedTickets.ticketId,ticketId),isNull(archivedTickets.restoredAt))).returning(); if(!row) throw new NotFoundError('Active archive record not found'); return row; }
export async function saveAttachmentBytes(attachmentId:string, content:Buffer) { if(content.length>25_000_000) throw new Error('Attachment exceeds 25 MB'); const sha256=createHash('sha256').update(content).digest('hex'); const [row]=await getDb().insert(attachmentBlobs).values({attachmentId,content:content.toString('base64'),sha256}).onConflictDoUpdate({target:attachmentBlobs.attachmentId,set:{content:content.toString('base64'),sha256}}).returning(); return row; }
export async function createBackupManifest(companyId:string|null, kind:'database'|'attachments'|'configuration', records:unknown[]) { const manifest={version:1,kind,companyId,recordCount:records.length,records}; const [row]=await getDb().insert(backupManifests).values({companyId,kind,manifest,checksum:checksum(manifest)}).returning(); return row; }
export function verifyBackupManifest(manifest:Record<string,unknown>, expected:string) { return manifest.version===1 && typeof manifest.recordCount==='number' && verifyChecksum(manifest,expected); }

const backupArchiveScope = 'company_id=$1 AND ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)';

// Old article creation could set a reviewer, but only the validated review workflow wrote
// the pending review state. Old change creation with empty audit details did not validate
// owners. The later writer validated owners when it began recording both linked-ID arrays.
const backupUserScope = `id IN (
  SELECT user_id FROM memberships WHERE company_id=$1
  UNION ALL
  SELECT target_user_id FROM people_audit
    WHERE company_id=$1 AND action IN (
      'person.created', 'person.updated', 'person.awaiting_invitation', 'person.invitation_activated',
      'knowledge.reviewer_assigned', 'problem.owner_verified', 'change.owner_verified'
    )
  UNION ALL
  SELECT actor_user_id FROM people_audit WHERE company_id=$1
  UNION ALL
  SELECT owner_id FROM knowledge_articles WHERE company_id=$1
  UNION ALL
  SELECT reviewer_id FROM knowledge_articles
    WHERE company_id=$1 AND status='review' AND reviewer_id<>owner_id
  UNION ALL
  SELECT invited_by FROM invitations WHERE company_id=$1
  UNION ALL
  SELECT manager_id FROM memberships WHERE company_id=$1
  UNION ALL
  SELECT requester_id FROM tickets WHERE company_id=$1
  UNION ALL
  SELECT assignee_id FROM tickets WHERE company_id=$1
  UNION ALL
  SELECT assignee_id FROM ticket_tasks WHERE ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
  UNION ALL
  SELECT author_user_id FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
  UNION ALL
  SELECT uploaded_by FROM ticket_attachments WHERE ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
  UNION ALL
  SELECT created_by FROM ticket_links
    WHERE ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
      AND linked_ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
  UNION ALL
  SELECT respondent_id FROM ticket_satisfaction
    WHERE company_id=$1 AND ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)
  UNION ALL
  SELECT owner_id FROM services WHERE company_id=$1
  UNION ALL
  SELECT requester_id FROM changes WHERE company_id=$1
  UNION ALL
  SELECT change_record.owner_id FROM changes change_record
    JOIN change_audit audit ON audit.company_id=change_record.company_id AND audit.change_id=change_record.id
    WHERE change_record.company_id=$1 AND audit.action='change.created'
      AND NOT (audit.details ? 'ownerEvidenceRecorded')
      AND jsonb_typeof(audit.details->'services')='array'
      AND jsonb_typeof(audit.details->'assets')='array'
  UNION ALL
  SELECT approver_id FROM change_approvals
    WHERE company_id=$1 AND change_id IN (SELECT id FROM changes WHERE company_id=$1)
  UNION ALL
  SELECT requester_id FROM catalog_requests WHERE company_id=$1
  UNION ALL
  SELECT approver_id FROM catalog_approvals
    WHERE company_id=$1 AND request_id IN (SELECT id FROM catalog_requests WHERE company_id=$1)
  UNION ALL
  SELECT decision_by FROM catalog_approvals
    WHERE company_id=$1 AND request_id IN (SELECT id FROM catalog_requests WHERE company_id=$1)
  UNION ALL
  SELECT assignee_id FROM catalog_tasks WHERE request_id IN (SELECT id FROM catalog_requests WHERE company_id=$1)
  UNION ALL
  SELECT custodian_id FROM assets WHERE company_id=$1
  UNION ALL
  SELECT actor_user_id FROM employee_imports WHERE company_id=$1
  UNION ALL
  SELECT actor_user_id FROM report_exports WHERE company_id=$1
  UNION ALL
  SELECT archived_by FROM archived_tickets WHERE ${backupArchiveScope}
  UNION ALL
  SELECT restored_by FROM archived_tickets WHERE ${backupArchiveScope}
  UNION ALL
  SELECT user_id FROM ticket_views WHERE company_id=$1
  UNION ALL
  SELECT service_owner_id FROM catalog_forms WHERE company_id=$1
  UNION ALL
  SELECT actor_user_id FROM asset_imports WHERE company_id=$1
  UNION ALL
  SELECT audit.actor_user_id FROM ticket_audit audit
    JOIN tickets ticket ON ticket.id=audit.ticket_id AND ticket.company_id=audit.company_id
    WHERE audit.company_id=$1
  UNION ALL
  SELECT audit.actor_user_id FROM catalog_audit audit
    JOIN catalog_requests request ON request.id=audit.request_id AND request.company_id=audit.company_id
    WHERE audit.company_id=$1
  UNION ALL
  SELECT audit.actor_user_id FROM change_audit audit
    JOIN changes change_record ON change_record.id=audit.change_id AND change_record.company_id=audit.company_id
    WHERE audit.company_id=$1
  UNION ALL
  SELECT audit.actor_user_id FROM problem_audit audit
    JOIN problems problem ON problem.id=audit.problem_id AND problem.company_id=audit.company_id
    WHERE audit.company_id=$1
  UNION ALL
  SELECT history.actor_user_id FROM asset_history history
    JOIN assets asset ON asset.id=history.asset_id AND asset.company_id=history.company_id
    WHERE history.company_id=$1
  UNION ALL
  SELECT history.to_custodian_id FROM asset_history history
    JOIN assets asset ON asset.id=history.asset_id AND asset.company_id=history.company_id
    WHERE history.company_id=$1 AND history.action IN ('assign', 'transfer', 'import', 'deactivation_transfer', 'asset.assigned')
  UNION ALL
  SELECT history.from_custodian_id FROM asset_history history
    JOIN assets asset ON asset.id=history.asset_id AND asset.company_id=history.company_id
    WHERE history.company_id=$1 AND history.action IN ('return', 'transfer', 'deactivation_transfer', 'asset.assigned', 'asset.returned')
)`;

const scopes: Record<string,string> = {
  companies:'id=$1', users:backupUserScope,
  departments:'company_id=$1', sites:'company_id=$1', groups:'company_id=$1', memberships:'company_id=$1', invitations:'company_id=$1', people_audit:'company_id=$1',
  tickets:'company_id=$1', ticket_messages:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_tasks:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_links:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1) OR linked_ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_attachments:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_audit:'company_id=$1',
  catalog_forms:'company_id=$1', catalog_requests:'company_id=$1', catalog_approvals:'company_id=$1', catalog_tasks:'request_id IN (SELECT id FROM catalog_requests WHERE company_id=$1)', catalog_audit:'company_id=$1',
  sla_policies:'company_id=$1', sla_holidays:'company_id=$1', routing_rules:'company_id=$1', ticket_sla_snapshots:'company_id=$1', sla_events:'company_id=$1',
  services:'company_id=$1', assets:'company_id=$1', asset_history:'company_id=$1', problems:'company_id=$1', problem_tickets:'problem_id IN (SELECT id FROM problems WHERE company_id=$1)', problem_audit:'company_id=$1',
  change_templates:'company_id=$1', changes:'company_id=$1', change_approvals:'company_id=$1', change_services:'change_id IN (SELECT id FROM changes WHERE company_id=$1)', change_assets:'change_id IN (SELECT id FROM changes WHERE company_id=$1)', change_audit:'company_id=$1',
  knowledge_articles:'company_id=$1', mailbox_messages:'company_id=$1', outbound_emails:'company_id=$1', report_exports:'company_id=$1', archived_tickets:backupArchiveScope, attachment_blobs:'attachment_id IN (SELECT a.id FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id WHERE t.company_id=$1)', ticket_satisfaction:'company_id=$1', backup_manifests:'company_id=$1', employee_imports:'company_id=$1', delivery_jobs:'company_id=$1', delivery_attempts:'job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)', asset_imports:'company_id=$1', ticket_views:'company_id=$1',
};
const tableOrder = Object.keys(scopes).filter((t)=>t!=='companies');
type RawTransaction = { unsafe: (query: string, values?: unknown[]) => Promise<Record<string, unknown>[]> };
async function withTransaction<T>(callback: (tx: RawTransaction) => Promise<T>): Promise<T> {
  const client: PoolClient = await getSql().connect();
  const tx: RawTransaction = { unsafe: async (query, values = []) => (await client.query(query, values as never)).rows };
  try {
    await client.query('BEGIN');
    const result = await callback(tx);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function foreignKeyColumns(tx: RawTransaction) {
  return await tx.unsafe(`SELECT DISTINCT source.relname AS table_name, source_col.attname AS column_name
    FROM pg_constraint fk JOIN pg_class source ON source.oid=fk.conrelid
    JOIN pg_namespace ns ON ns.oid=source.relnamespace
    JOIN unnest(fk.conkey) AS key(attnum) ON true
    JOIN pg_attribute source_col ON source_col.attrelid=source.oid AND source_col.attnum=key.attnum
    WHERE fk.contype='f' AND ns.nspname=current_schema()`) as Array<{table_name:string;column_name:string}>;
}
type BackupRow=Record<string,unknown>;
type OmittedOwnerAssignment = { type: 'problem' | 'change'; number: string };
type BackupWarning = {
  code: 'unverified_owner_assignments';
  message: string;
  records: OmittedOwnerAssignment[];
};
type RecoveryManifest = {
  version: number;
  sourceCompanyId: string;
  createdAt: string;
  warnings?: BackupWarning[];
  tables: Record<string, BackupRow[]>;
  files: Array<{id:string;filename:string;sha256:string;bytes:number;content:string}>;
};
const membershipReferences = ['manager_id', 'department_id', 'site_id', 'group_id'] as const;
type SourceMembership = {
  user_id: string;
  role: Role;
  active: boolean;
  user_active: boolean;
  awaiting_invitation: boolean;
  invitation_enrollment_blocked: boolean;
} & Record<typeof membershipReferences[number], string | null>;
export async function backupCompany(companyId:string, actorUserId:string, role:Role) {
  if(role!=='admin')throw new ForbiddenError('Only administrators may perform backup and restore');
  return withTransaction(async (tx) => {
    await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const tables:Record<string, BackupRow[]> = {};
    for (const table of ['companies', ...tableOrder]) {
      const rows=await tx.unsafe(`SELECT to_jsonb(r) AS row FROM "${table}" r WHERE ${scopes[table]}`, [companyId]) as Array<{row:BackupRow}>;
      tables[table]=rows.map((r)=>{
        if(table==='users'){const safe={...r.row};delete safe.password_hash;delete safe.managed_identity;return safe;}
        if(table==='invitations'){const safe={...r.row};delete safe.token_hash;return safe;}
        return r.row;
      });
    }
    const verifiedUserIds = new Set(tables.users.map((row) => row.id));
    // These nullable references have legacy writers that did not verify tenant membership.
    for (const article of tables.knowledge_articles) {
      if (!verifiedUserIds.has(article.reviewer_id)) article.reviewer_id = null;
    }
    // Older problem ownership alone carries no proof. Verified historical tenant activity
    // still preserves the assignment when the membership and owner marker are absent.
    const omittedOwners: OmittedOwnerAssignment[] = [];
    for (const [table, type] of [['problems', 'problem'], ['changes', 'change']] as const) {
      for (const record of tables[table]) {
        if (record.owner_id == null || verifiedUserIds.has(record.owner_id)) continue;
        record.owner_id = null;
        if (typeof record.number === 'string') omittedOwners.push({ type, number: record.number });
      }
    }
    for (const audit of tables.people_audit) {
      if (!verifiedUserIds.has(audit.target_user_id)) audit.target_user_id = null;
    }
    for (const history of tables.asset_history) {
      if (!verifiedUserIds.has(history.from_custodian_id)) history.from_custodian_id = null;
      if (!verifiedUserIds.has(history.to_custodian_id)) history.to_custodian_id = null;
    }
    const memberIds = new Set(tables.memberships.map((row) => row.user_id));
    const groupIds = new Set(tables.groups.map((row) => row.id));
    for (const rule of tables.routing_rules) {
      const invalidAssignee = rule.target_assignee_id != null && !memberIds.has(rule.target_assignee_id);
      const invalidGroup = rule.target_group_id != null && !groupIds.has(rule.target_group_id);
      if (invalidAssignee) rule.target_assignee_id = null;
      if (invalidGroup) rule.target_group_id = null;
      if ((invalidAssignee || invalidGroup) && rule.target_assignee_id == null && rule.target_group_id == null) rule.active = false;
    }
    const files=await tx.unsafe(`SELECT a.id,a.filename,b.content,b.sha256,octet_length(decode(b.content,'base64')) AS bytes FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id JOIN attachment_blobs b ON b.attachment_id=a.id WHERE t.company_id=$1 ORDER BY a.id`,[companyId]) as Array<{id:string;filename:string;content:string;sha256:string;bytes:number}>;
    for(const file of files) if(createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')!==file.sha256) throw new Error('Attachment integrity mismatch before backup');
    const warnings: BackupWarning[] = omittedOwners.length ? [{
      code: 'unverified_owner_assignments',
      message: 'These records will restore without owners because their company association could not be verified. Review and reassign owners after restore.',
      records: omittedOwners,
    }] : [];
    const manifest: RecoveryManifest = {
      version: 1,
      sourceCompanyId: companyId,
      createdAt: new Date().toISOString(),
      ...(warnings.length ? { warnings } : {}),
      tables,
      files: files.map((file) => ({
        id: file.id, filename: file.filename, sha256: file.sha256, bytes: Number(file.bytes), content: file.content,
      })),
    };
    const checksumValue=signBackupManifest(manifest);
    await tx.unsafe('INSERT INTO people_audit(company_id,actor_user_id,action,details) VALUES($1,$2,$3,$4)',[companyId,actorUserId,'recovery.backup_created',JSON.stringify({checksum:checksumValue,tables:tableOrder.length})]);
    return {manifest,checksum:checksumValue};
  });
}

export async function restoreCompany(backup: {manifest:RecoveryManifest;checksum:string}, sourceCompanyId:string, actorUserId:string, role:Role) {
  if(role!=='admin')throw new ForbiddenError('Only administrators may perform backup and restore');
  const {manifest}=backup;
  if(!manifest||manifest.version!==1||!manifest.tables||!verifyBackupSignature(manifest,backup.checksum)) throw new Error('Backup signature is invalid');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(manifest.sourceCompanyId)||manifest.sourceCompanyId!==sourceCompanyId) throw new Error('Backup belongs to a different company');
  if(!manifest.tables.companies?.some((row)=>row.id===manifest.sourceCompanyId)) throw new Error('Backup source company is missing');
  for(const file of manifest.files??[]){const bytes=Buffer.from(file.content,'base64');if(bytes.length!==file.bytes||createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw new Error('Attachment byte verification failed');}
  return withTransaction(async(tx)=>{
    const source = await tx.unsafe('SELECT id FROM companies WHERE id=$1 AND active FOR SHARE', [sourceCompanyId]);
    const current = await tx.unsafe(`SELECT m.user_id, m.role, m.manager_id, m.department_id, m.site_id, m.group_id,
        m.active, u.active AS user_active, m.awaiting_invitation, m.invitation_enrollment_blocked
      FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.company_id=$1 ORDER BY m.user_id FOR SHARE OF m,u`, [sourceCompanyId]) as SourceMembership[];
    const currentMembers = new Map(current.map((member) => [member.user_id, member]));
    const actor = currentMembers.get(actorUserId);
    if (!source.length || actor?.role !== 'admin' || !actor.active || !actor.user_active || actor.awaiting_invitation) {
      throw new ForbiddenError('Only active source administrators may restore a backup');
    }
    const mapping=new Map<string,string>();
    const companyId=randomUUID();mapping.set(manifest.sourceCompanyId,companyId);
    for(const old of manifest.tables.users??[]){if(typeof old.email!=='string'||typeof old.id!=='string')throw new Error('Backup user identity is invalid');const existing=await tx.unsafe('SELECT id FROM users WHERE email=$1',[old.email]) as Array<{id:string}>;const id=existing[0]?.id??randomUUID();mapping.set(old.id,id);}
    for(const table of ['companies',...tableOrder]) for(const row of manifest.tables[table]??[]) if(typeof row.id==='string'&&!mapping.has(row.id))mapping.set(row.id,randomUUID());
    const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const foreignKeys=await foreignKeyColumns(tx);
    for(const [table,rows] of Object.entries(manifest.tables)){
      if(!scopes[table]&&table!=='companies')throw new Error(`Unsupported backup table ${table}`);
      if(!Array.isArray(rows))throw new Error(`Invalid backup rows for ${table}`);
      for(const row of rows) for(const fk of foreignKeys.filter((item)=>item.table_name===table)) { const value=row[fk.column_name]; if(value!==null&&value!==undefined&&(typeof value!=='string'||!uuidPattern.test(value)||!mapping.has(value))) throw new Error(`Backup contains an invalid or foreign UUID reference in ${table}.${fk.column_name}`); }
    }
    const legacyPendingUsers = new Set((manifest.tables.people_audit ?? [])
      .filter((row) => row.company_id === sourceCompanyId && row.action === 'person.awaiting_invitation')
      .map((row) => row.target_user_id));
    const restoredMembers = new Map<string, SourceMembership>();
    for (const row of manifest.tables.memberships ?? []) {
      if (typeof row.user_id !== 'string' || mapping.get(row.user_id) !== row.user_id) continue;
      const currentMember = currentMembers.get(row.user_id);
      // Relay roles grant different capabilities. A changed role requires a fresh grant.
      if (currentMember?.active && currentMember.user_active && !currentMember.awaiting_invitation
        && row.active === true && !(row.awaiting_invitation ?? legacyPendingUsers.has(row.user_id))
        && row.role === currentMember.role) {
        restoredMembers.set(row.user_id, currentMember);
      }
    }
    const liveForms = await tx.unsafe('SELECT id, service_owner_id, requires_configured_owner FROM catalog_forms WHERE company_id=$1 AND active FOR SHARE', [sourceCompanyId]);
    const formsById = new Map(liveForms.map((form) => [form.id, form]));
    const liveApprovals = await tx.unsafe(`SELECT a.id, a.approver_id, a.request_id, a.stage, a.decision, r.status, r.requester_id
      FROM catalog_approvals a JOIN catalog_requests r ON r.id=a.request_id AND r.company_id=a.company_id
      WHERE a.company_id=$1 FOR SHARE OF a,r`, [sourceCompanyId]);
    const approvalsById = new Map(liveApprovals.map((approval) => [approval.id, approval]));
    const requestsById = new Map((manifest.tables.catalog_requests ?? []).map((request) => [request.id, request]));
    const restoredManagers = new Map<string, string>();
    for (const row of manifest.tables.memberships ?? []) {
      if (typeof row.user_id !== 'string' || typeof row.manager_id !== 'string') continue;
      if (restoredMembers.get(row.user_id)?.manager_id === row.manager_id && restoredMembers.has(row.manager_id)) {
        restoredManagers.set(row.user_id, row.manager_id);
      }
    }
    let restoredActor = false;
    let restoredCompany:BackupRow|undefined;
    for(const table of ['companies',...tableOrder]) for(const original of manifest.tables[table]??[]){
      if(table==='users'&&typeof original.email==='string'){const found=await tx.unsafe('SELECT id FROM users WHERE email=$1',[original.email]);if(found.length)continue;}
      const row=JSON.parse(JSON.stringify(original),(key,value)=>typeof value==='string'&&mapping.has(value)?mapping.get(value):value) as BackupRow;
      if(table==='users'){row.password_hash=await hashPassword(randomBytes(32).toString('base64url'));row.password_changed_at=new Date().toISOString();row.managed_identity=null;}
      if(table==='invitations')row.token_hash=createHash('sha256').update(randomBytes(32)).digest('hex');
      if (table === 'memberships') {
        const member = typeof original.user_id === 'string' ? restoredMembers.get(original.user_id) : undefined;
        const live = typeof original.user_id === 'string' && original.user_id === row.user_id
          ? currentMembers.get(original.user_id) : undefined;
        const isActor = row.user_id === actorUserId;
        const snapshotPending = original.awaiting_invitation ?? legacyPendingUsers.has(original.user_id);
        const snapshotBlocked = original.invitation_enrollment_blocked ??
          (original.awaiting_invitation == null && snapshotPending === true && original.active === false);
        const livePending = live?.awaiting_invitation === true;
        // A verified enrollment completed since backup still needs a new grant in the restored company.
        const enrolledSinceBackup = snapshotPending === true && snapshotBlocked !== true
          && live?.active === true && live.user_active && !livePending && !live.invitation_enrollment_blocked;
        const awaitingInvitation = !isActor && !enrolledSinceBackup && (snapshotPending === true || livePending);
        row.awaiting_invitation = awaitingInvitation;
        row.invitation_enrollment_blocked = awaitingInvitation && (snapshotBlocked === true
          || live?.invitation_enrollment_blocked === true || (snapshotPending === true) !== livePending);
        row.active = isActor || Boolean(member);
        row.role = isActor ? actor.role : member?.role ?? 'requester';
        for (const field of membershipReferences) {
          if (!member || member[field] !== original[field]) row[field] = null;
        }
        if (typeof original.user_id !== 'string' || restoredManagers.get(original.user_id) !== original.manager_id) {
          row.manager_id = null;
        }
        restoredActor ||= isActor;
      }
      if(table==='companies'){
        row.id=companyId;
        row.slug=`${String(row.slug).slice(0,38)}-restored-${companyId.slice(0,8)}`;
        row.name=`${String(row.name)} (restored)`;
        row.active=true;
        // A recovery owner must be explicitly established for the restored company.
        row.owner_email=null;
        row.recovery_owner_version=0;
      }
      if (table === 'catalog_forms') {
        const owner = typeof original.service_owner_id === 'string' ? restoredMembers.get(original.service_owner_id) : undefined;
        const live = formsById.get(original.id);
        row.requires_configured_owner = original.requires_configured_owner === true || live?.requires_configured_owner === true;
        if (!owner || owner.role === 'requester' || live?.service_owner_id !== original.service_owner_id) {
          row.service_owner_id = null;
          if (typeof original.service_owner_id === 'string' || typeof live?.service_owner_id === 'string') {
            row.requires_configured_owner = true;
          }
        }
      }
      if (table === 'catalog_approvals') {
        const live = approvalsById.get(original.id);
        const approver = typeof original.approver_id === 'string' ? restoredMembers.get(original.approver_id) : undefined;
        const request = requestsById.get(original.request_id);
        const requester = request?.requester_id;
        const designatedManager = original.stage === 'manager' && typeof requester === 'string'
          && restoredManagers.get(requester) === original.approver_id;
        const pendingGrant = request?.status === 'pending_approval' && original.decision === 'pending';
        if (!approver || !live || live.request_id !== original.request_id || live.requester_id !== requester || live.stage !== original.stage
          || live.approver_id !== original.approver_id || live.decision !== original.decision
          || (pendingGrant && live.status !== 'pending_approval')
          || original.approver_id === requester || (approver.role === 'requester' && !designatedManager)) {
          row.approver_id = null;
        }
        row.idempotency_key = null;
      }
      if(table==='ticket_attachments')row.storage_key=`recovery/${companyId}/${String(row.id)}`;
      if (table === 'delivery_jobs') {
        // Accepted receipts still identify ticket threads. Restored rows never authorize a send.
        row.status = row.status === 'accepted' ? 'accepted' : 'restored';
        row.payload = '';
        row.managed_request = null;
        row.managed_claim = null;
        row.managed_receipt_seen = false;
        row.next_at = '9999-12-31T00:00:00Z';
        row.last_error = 'Restored delivery history. Sending requires a new delivery.';
      }
      if(!Object.keys(row).length)continue;
      for(const fk of foreignKeys.filter((item)=>item.table_name===table)) if(typeof row[fk.column_name]==='string'&&mapping.has(row[fk.column_name] as string)) row[fk.column_name]=mapping.get(row[fk.column_name] as string);
      const result=await tx.unsafe(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}",$1::jsonb) RETURNING *`,[JSON.stringify(row)]) as BackupRow[];
      if(table==='companies')restoredCompany=result[0];
    }
    const restoredCounts:Record<string,number>={};
    for(const table of ['companies',...tableOrder]){
      const rows=table==='users' ? await tx.unsafe('SELECT count(*)::int AS count FROM users WHERE id=ANY($1::uuid[])',[[...mapping.values()]]) as Array<{count:number}> : await tx.unsafe(`SELECT count(*)::int AS count FROM "${table}" WHERE ${scopes[table]}`,[companyId]) as Array<{count:number}>;
      restoredCounts[table]=rows[0]?.count??0;
      if(restoredCounts[table]!==manifest.tables[table]?.length)throw new Error(`Restore row count mismatch for ${table}`);
    }
    if (!restoredActor) {
      await tx.unsafe("INSERT INTO memberships(company_id,user_id,role,active) VALUES($1,$2,'admin',true)", [companyId, actorUserId]);
      restoredCounts.memberships++;
    }
    await tx.unsafe(`WITH cleared AS (
      UPDATE tickets t SET assignee_id=NULL
      FROM tickets previous
      LEFT JOIN memberships m ON m.company_id=previous.company_id AND m.user_id=previous.assignee_id
      LEFT JOIN groups g ON g.id=previous.group_id AND g.company_id=previous.company_id
      WHERE t.id=previous.id AND t.company_id=$1 AND t.assignee_id IS NOT NULL
        AND (m.active IS DISTINCT FROM true OR m.role NOT IN ('admin','it_manager','technician')
          OR (m.role='technician' AND g.sensitive AND m.group_id IS DISTINCT FROM t.group_id))
      RETURNING t.id, previous.assignee_id
    )
    INSERT INTO ticket_audit(company_id,ticket_id,actor_user_id,action,details)
    SELECT $1,id,$2,'recovery.assignment_cleared',jsonb_build_object('assigneeId',assignee_id) FROM cleared`, [companyId, actorUserId]);
    await tx.unsafe('INSERT INTO people_audit(company_id,actor_user_id,action,details) VALUES($1,$2,$3,$4)',[companyId,actorUserId,'recovery.restored',JSON.stringify({
      sourceCompanyId:manifest.sourceCompanyId, checksum:backup.checksum, snapshotMemberships:manifest.tables.memberships,
      snapshotCatalogApprovers:manifest.tables.catalog_approvals?.map(({ id, approver_id }) => ({ id, approver_id })),
      snapshotCatalogFormOwners:manifest.tables.catalog_forms?.filter(({ service_owner_id }) => service_owner_id != null)
        .map(({ id, service_owner_id }) => ({ id, service_owner_id })),
    })]);
    const verified=await tx.unsafe(`SELECT a.id,b.content,b.sha256 FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id JOIN attachment_blobs b ON b.attachment_id=a.id WHERE t.company_id=$1`,[companyId]) as Array<{id:string;content:string;sha256:string}>;
    for(const file of verified)if(createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')!==file.sha256)throw new Error('Restored attachment checksum mismatch');
    return {company:typeof restoredCompany?.id==='string'?restoredCompany.id:companyId,restoredTables:tableOrder.length,counts:restoredCounts,attachmentsVerified:verified.length,attachmentChecksums:verified.map((r)=>({attachmentId:r.id,sha256:r.sha256,bytes:Buffer.from(r.content,'base64').length}))};
  });
}
