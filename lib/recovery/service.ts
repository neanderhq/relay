import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb, getSql } from '../../db/client.ts';
import { archivedTickets, attachmentBlobs, backupManifests, tickets } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
const staff = ['admin','it_manager'];
export function assertRecoveryRole(role: Role) { if (!staff.includes(role)) throw new Error('Only administrators or IT managers may perform recovery actions'); }
export function checksum(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export function verifyChecksum(manifest: unknown, expected: string) { return checksum(manifest) === expected; }
export async function archiveTicket(companyId:string, ticketId:string, actorUserId:string, actorRole:Role, reason:string) { assertRecoveryRole(actorRole); if (!reason?.trim()) throw new Error('Archive reason is required'); return getDb().transaction(async tx => { const ticket=(await tx.select().from(tickets).where(and(eq(tickets.id,ticketId),eq(tickets.companyId,companyId))))[0]; if(!ticket) throw new Error('Ticket not found'); const active=(await tx.select().from(archivedTickets).where(and(eq(archivedTickets.ticketId,ticketId),isNull(archivedTickets.restoredAt))))[0]; if(active) throw new Error('Ticket is already archived'); const [row]=await tx.insert(archivedTickets).values({companyId,ticketId,archivedBy:actorUserId,reason:reason.trim()}).returning(); return row; }); }
export async function restoreTicket(companyId:string, ticketId:string, actorUserId:string, actorRole:Role) { assertRecoveryRole(actorRole); const [row]=await getDb().update(archivedTickets).set({restoredAt:new Date(),restoredBy:actorUserId}).where(and(eq(archivedTickets.companyId,companyId),eq(archivedTickets.ticketId,ticketId),isNull(archivedTickets.restoredAt))).returning(); if(!row) throw new Error('Active archive record not found'); return row; }
export async function saveAttachmentBytes(attachmentId:string, content:Buffer) { if(content.length>25_000_000) throw new Error('Attachment exceeds 25 MB'); const sha256=createHash('sha256').update(content).digest('hex'); const [row]=await getDb().insert(attachmentBlobs).values({attachmentId,content:content.toString('base64'),sha256}).onConflictDoUpdate({target:attachmentBlobs.attachmentId,set:{content:content.toString('base64'),sha256}}).returning(); return row; }
export async function createBackupManifest(companyId:string|null, kind:'database'|'attachments'|'configuration', records:unknown[]) { const manifest={version:1,kind,companyId,recordCount:records.length,records}; const [row]=await getDb().insert(backupManifests).values({companyId,kind,manifest,checksum:checksum(manifest)}).returning(); return row; }
export function verifyBackupManifest(manifest:Record<string,unknown>, expected:string) { return manifest.version===1 && typeof manifest.recordCount==='number' && verifyChecksum(manifest,expected); }

const scopes: Record<string,string> = {
  companies:'id=$1', users:'id IN (SELECT user_id FROM memberships WHERE company_id=$1)', memberships:'company_id=$1', invitations:'company_id=$1',
  departments:'company_id=$1', sites:'company_id=$1', groups:'company_id=$1', people_audit:'company_id=$1',
  tickets:'company_id=$1', ticket_messages:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_tasks:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_links:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1) OR linked_ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_attachments:'ticket_id IN (SELECT id FROM tickets WHERE company_id=$1)', ticket_audit:'company_id=$1',
  catalog_forms:'company_id=$1', catalog_requests:'company_id=$1', catalog_approvals:'company_id=$1', catalog_tasks:'request_id IN (SELECT id FROM catalog_requests WHERE company_id=$1)', catalog_audit:'company_id=$1',
  sla_policies:'company_id=$1', sla_holidays:'company_id=$1', routing_rules:'company_id=$1', ticket_sla_snapshots:'company_id=$1', sla_events:'company_id=$1',
  services:'company_id=$1', assets:'company_id=$1', asset_history:'company_id=$1', problems:'company_id=$1', problem_tickets:'problem_id IN (SELECT id FROM problems WHERE company_id=$1)', problem_audit:'company_id=$1',
  change_templates:'company_id=$1', changes:'company_id=$1', change_approvals:'company_id=$1', change_services:'change_id IN (SELECT id FROM changes WHERE company_id=$1)', change_assets:'change_id IN (SELECT id FROM changes WHERE company_id=$1)', change_audit:'company_id=$1',
  knowledge_articles:'company_id=$1', mailbox_messages:'company_id=$1', outbound_emails:'company_id=$1', report_exports:'company_id=$1', archived_tickets:'company_id=$1', attachment_blobs:'attachment_id IN (SELECT a.id FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id WHERE t.company_id=$1)', ticket_satisfaction:'company_id=$1', backup_manifests:'company_id=$1', employee_imports:'company_id=$1', delivery_jobs:'company_id=$1', delivery_attempts:'job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)', asset_imports:'company_id=$1', ticket_views:'company_id=$1',
};
const tableOrder = Object.keys(scopes).filter((t)=>t!=='companies');
type BackupRow=Record<string,unknown>;
type RecoveryManifest={version:number;sourceCompanyId:string;createdAt:string;tables:Record<string,BackupRow[]>;files:Array<{id:string;filename:string;sha256:string;bytes:number;content:string}>};
export async function backupCompany(companyId:string, actorUserId:string, role:Role) {
  if(role!=='admin')throw new Error('Only administrators may perform backup and restore');
  return getSql().begin(async (tx) => {
    await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const tables:Record<string, BackupRow[]> = {};
    for (const table of ['companies', ...tableOrder]) {
      const rows=await tx.unsafe(`SELECT to_jsonb(r) AS row FROM "${table}" r WHERE ${scopes[table]}`, [companyId]) as Array<{row:BackupRow}>;
      tables[table]=rows.map((r)=>r.row);
    }
    const files=await tx.unsafe(`SELECT a.id,a.filename,b.content,b.sha256,octet_length(decode(b.content,'base64')) AS bytes FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id JOIN attachment_blobs b ON b.attachment_id=a.id WHERE t.company_id=$1 ORDER BY a.id`,[companyId]) as Array<{id:string;filename:string;content:string;sha256:string;bytes:number}>;
    for(const file of files) if(createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')!==file.sha256) throw new Error('Attachment integrity mismatch before backup');
    const manifest:RecoveryManifest={version:1,sourceCompanyId:companyId,createdAt:new Date().toISOString(),tables,files:files.map((f)=>({id:f.id,filename:f.filename,sha256:f.sha256,bytes:Number(f.bytes),content:f.content}))};
    const checksumValue=checksum(manifest);
    await tx.unsafe('INSERT INTO people_audit(company_id,actor_user_id,action,details) VALUES($1,$2,$3,$4)',[companyId,actorUserId,'recovery.backup_created',JSON.stringify({checksum:checksumValue,tables:tableOrder.length})]);
    return {manifest,checksum:checksumValue};
  });
}

export async function restoreCompany(backup: {manifest:RecoveryManifest;checksum:string}, actorUserId:string, role:Role) {
  if(role!=='admin')throw new Error('Only administrators may perform backup and restore');
  const {manifest}=backup;
  if(!manifest||manifest.version!==1||!manifest.tables||!verifyChecksum(manifest,backup.checksum)) throw new Error('Backup checksum is invalid');
  for(const file of manifest.files??[]){const bytes=Buffer.from(file.content,'base64');if(bytes.length!==file.bytes||createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw new Error('Attachment byte verification failed');}
  return getSql().begin(async(tx)=>{
    const mapping=new Map<string,string>();
    const companyId=randomUUID();mapping.set(manifest.sourceCompanyId,companyId);
    for(const old of manifest.tables.users??[]){if(typeof old.email!=='string'||typeof old.id!=='string')continue;const existing=await tx.unsafe('SELECT id FROM users WHERE email=$1',[old.email]) as Array<{id:string}>;mapping.set(old.id,existing[0]?.id??randomUUID());}
    for(const table of ['companies',...tableOrder]) for(const row of manifest.tables[table]??[]) if(typeof row.id==='string'&&!mapping.has(row.id))mapping.set(row.id,randomUUID());
    let restoredCompany:BackupRow|undefined;
    for(const table of ['companies',...tableOrder]) for(const original of manifest.tables[table]??[]){
      if(table==='users'&&typeof original.email==='string'){const found=await tx.unsafe('SELECT id FROM users WHERE email=$1',[original.email]);if(found.length)continue;}
      const row=JSON.parse(JSON.stringify(original),(key,value)=>typeof value==='string'&&mapping.has(value)?mapping.get(value):value) as BackupRow;
      if(table==='companies'){row.id=companyId;row.slug=`${String(row.slug).slice(0,38)}-restored-${companyId.slice(0,8)}`;row.name=`${String(row.name)} (restored)`;}
      if(table==='ticket_attachments')row.storage_key=`recovery/${companyId}/${String(row.id)}`;
      if(table==='delivery_jobs'){row.status='uncertain';row.last_error='Restored queue item requires review before delivery';}
      if(!Object.keys(row).length)continue;
      const result=await tx.unsafe(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}",$1::jsonb) RETURNING *`,[JSON.stringify(row)]) as BackupRow[];
      if(table==='companies')restoredCompany=result[0];
    }
    const restoredCounts:Record<string,number>={};
    for(const table of ['companies',...tableOrder]){
      const rows=await tx.unsafe(`SELECT count(*)::int AS count FROM "${table}" WHERE ${scopes[table]}`,[companyId]) as Array<{count:number}>;
      restoredCounts[table]=rows[0]?.count??0;
      if(restoredCounts[table]!==manifest.tables[table]?.length)throw new Error(`Restore row count mismatch for ${table}`);
    }
    await tx.unsafe('INSERT INTO people_audit(company_id,actor_user_id,action,details) VALUES($1,$2,$3,$4)',[companyId,actorUserId,'recovery.restored',JSON.stringify({sourceCompanyId:manifest.sourceCompanyId,checksum:backup.checksum})]);
    const verified=await tx.unsafe(`SELECT a.id,b.content,b.sha256 FROM ticket_attachments a JOIN tickets t ON t.id=a.ticket_id JOIN attachment_blobs b ON b.attachment_id=a.id WHERE t.company_id=$1`,[companyId]) as Array<{id:string;content:string;sha256:string}>;
    for(const file of verified)if(createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')!==file.sha256)throw new Error('Restored attachment checksum mismatch');
    return {company:typeof restoredCompany?.id==='string'?restoredCompany.id:companyId,restoredTables:tableOrder.length,counts:restoredCounts,attachmentsVerified:verified.length,attachmentChecksums:verified.map((r)=>({attachmentId:r.id,sha256:r.sha256,bytes:Buffer.from(r.content,'base64').length}))};
  });
}
