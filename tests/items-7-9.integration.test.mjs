import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { fixture } from './integration-support.mjs';
import { createArticle, publishArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { createChange, approveChange, updateChange } from '../lib/changes/service.ts';
import { queueMail, seal, unseal } from '../lib/jobs/queue.ts';
import { listJobs, prepareMail, retryJob, runJobs } from '../lib/jobs/worker.ts';
import { assertSigned, setManagedMailEnv } from './managed-mail-fixture.mjs';
import { addAttachment, createTicket } from '../lib/tickets/service.ts';
import { createAsset, transferAsset } from '../lib/assets/service.ts';
import { createSession, resetPassword } from '../lib/auth/service.ts';
import { backupCompany, restoreCompany, saveAttachmentBytes, signBackupManifest } from '../lib/recovery/service.ts';
import { createProblem } from '../lib/problems/service.ts';
import { POST as restoreRoute } from '../app/api/recovery/restore/route.ts';
import { POST as breakGlassRoute } from '../app/api/auth/recovery/break-glass/route.ts';
import { POST as recordOwnerRoute } from '../app/api/recovery/owner/route.ts';
import { GET as getOwnerRoute } from '../app/api/recovery/owner/route.ts';
import { getDb } from '../db/client.ts';

test('items 7–9 emergency change, independent knowledge review, durable mail, and isolated restore', async (t) => {
  const f=await fixture(t);const {sql,companyId,userId,requesterId,addUser}=f;
  process.env.RELAY_BACKUP_SIGNING_KEY='isolated-backup-signing-key-for-integration-tests';
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  const reviewer=await addUser('technician');
  const article=(await createArticle(companyId,userId,'admin',{title:'Emergency runbook',body:'Steps',visibility:'it_only',status:'published'}))[0];
  assert.equal(article.status,'draft');
  await submitArticleReview(companyId,userId,'admin',article.id,reviewer.id);
  await assert.rejects(()=>publishArticle(companyId,userId,'admin',article.id),/independent reviewer/);
  assert.equal((await publishArticle(companyId,reviewer.id,'technician',article.id)).status,'published');

  const emergency=await createChange(companyId,userId,'admin',{number:'CH-EM-1',title:'Emergency patch',description:'Patch service',type:'emergency',risk:4,implementationPlan:'Apply patch',testPlan:'Run checks',rollbackPlan:'Revert patch'});
  const adminApprover=await addUser('admin');
  const managerApprover=await addUser('it_manager');
  let changeState=emergency; const submitted=await updateChange(companyId,userId,'admin',emergency.id,{version:changeState.version,status:'pending_approval'}); changeState=submitted;
  await assert.rejects(()=>approveChange(companyId,reviewer.id,'technician',emergency.id,'approved',submitted.version),/Only managers/);
  await assert.rejects(()=>approveChange(companyId,managerApprover.id,'it_manager',emergency.id,'approved',submitted.version),/administrator approval/);
  await approveChange(companyId,adminApprover.id,'admin',emergency.id,'approved',submitted.version);
  changeState=await updateChange(companyId,userId,'admin',emergency.id,{version:changeState.version,status:'scheduled'});
  changeState=await updateChange(companyId,userId,'admin',emergency.id,{version:changeState.version,status:'implementing'});
  const completed=await updateChange(companyId,userId,'admin',emergency.id,{version:changeState.version,status:'completed',emergencyReviewed:true});
  assert.ok(completed.emergencyReviewedAt);
  const failedChange=await createChange(companyId,userId,'admin',{number:'CH-FAIL-1',title:'Failed rollout',description:'Rollback needed',type:'normal',risk:3,implementationPlan:'Deploy',testPlan:'Check',rollbackPlan:'Revert'});
  let failedState=failedChange; const failedSubmit=await updateChange(companyId,userId,'admin',failedChange.id,{version:failedState.version,status:'pending_approval'}); failedState=failedSubmit;
  await approveChange(companyId,managerApprover.id,'it_manager',failedChange.id,'approved',failedSubmit.version);
  failedState=await updateChange(companyId,userId,'admin',failedChange.id,{version:failedState.version,status:'scheduled'});
  failedState=await updateChange(companyId,userId,'admin',failedChange.id,{version:failedState.version,status:'implementing'});
  const failed=await updateChange(companyId,userId,'admin',failedChange.id,{version:failedState.version,status:'failed',outcome:'Validation failed; restored previous release'});
  assert.equal(failed.status,'failed');assert.match(failed.outcome,/restored previous release/);
  process.env.RELAY_RECOVERY_SECRET='isolated-break-glass-secret-for-integration-tests';
  process.env.RELAY_PUBLIC_URL='https://relay.example.test';
  const missingOwner=await breakGlassRoute(new Request('http://localhost/api/auth/recovery/break-glass',{method:'POST',headers:{authorization:`Bearer ${process.env.RELAY_RECOVERY_SECRET}`,'content-type':'application/json'},body:JSON.stringify({companyId})}));
  assert.equal(missingOwner.status,404);assert.equal((await missingOwner.json()).error,'No recoverable owner email is configured for this company');
  const ownerSession=await createSession(userId);
  const ownerEmail=(await sql`select email from users where id=${userId}`)[0].email;
  const signedOutOwnerSettings=await getOwnerRoute(new Request(`http://localhost/api/recovery/owner?companyId=${companyId}`));
  assert.equal(signedOutOwnerSettings.status,401);
  const configuredOwner=await recordOwnerRoute(new Request(`http://localhost/api/recovery/owner?companyId=${companyId}`,{method:'POST',headers:{cookie:`relay_session=${encodeURIComponent(ownerSession)}`,'content-type':'application/json'},body:JSON.stringify({ownerEmail:'temporary-owner@example.test'})}));
  assert.equal(configuredOwner.status,200);
  const recordedOwner=await recordOwnerRoute(new Request(`http://localhost/api/recovery/owner?companyId=${companyId}`,{method:'POST',headers:{cookie:`relay_session=${encodeURIComponent(ownerSession)}`,'content-type':'application/json'},body:JSON.stringify({ownerEmail})}));
  assert.equal(recordedOwner.status,200);
  const ownerSettings=await getOwnerRoute(new Request(`http://localhost/api/recovery/owner?companyId=${companyId}`,{headers:{cookie:`relay_session=${encodeURIComponent(ownerSession)}`}}));
  assert.equal((await ownerSettings.json()).ownerEmail,ownerEmail);
  assert.equal((await sql`select count(*)::int as n from people_audit where company_id=${companyId} and action='recovery.owner_email_updated'`)[0].n,2);
  await sql`update users set active=false where id=${userId}`;
  await sql`update memberships set active=false, role='requester' where company_id=${companyId} and user_id=${userId}`;
  const breakGlass=await breakGlassRoute(new Request('http://localhost/api/auth/recovery/break-glass',{method:'POST',headers:{authorization:`Bearer ${process.env.RELAY_RECOVERY_SECRET}`,'content-type':'application/json'},body:JSON.stringify({companyId})}));
  assert.equal(breakGlass.status,202);
  assert.deepEqual((await sql`select active from users where id=${userId}`)[0].active,false);
  assert.deepEqual((await sql`select active,role from memberships where company_id=${companyId} and user_id=${userId}`)[0],{active:false,role:'requester'});
  const [recoveryJob]=await sql`select payload from delivery_jobs where company_id=${companyId} and event_key like 'break-glass:%' order by created_at desc limit 1`;
  const resetToken=new URL(unseal(recoveryJob.payload).actionUrl).searchParams.get('token');
  assert.equal(await resetPassword(resetToken,'NewSafePass123!'),true);
  assert.deepEqual((await sql`select users.active as user_active,memberships.active as membership_active,memberships.role from users join memberships on memberships.user_id=users.id where users.id=${userId} and memberships.company_id=${companyId}`)[0],{user_active:true,membership_active:true,role:'admin'});
  assert.equal(await resetPassword(resetToken,'AnotherSafePass123!'),false);
  assert.equal((await sql`select count(*)::int as n from people_audit where company_id=${companyId} and action='recovery.break_glass_requested'`)[0].n,1);

  process.env.RELAY_QUEUE_SECRET='isolated-integration-test-queue-secret-32-characters';
  setManagedMailEnv(t);
  const [queuedJob] = await getDb().transaction((tx) => queueMail(tx,companyId,'ticket_reply','jobs-once-test',{email:'safe@example.invalid',subject:'Test reply',text:'No private content'}));
  const submittedKeys = [];
  const fake = async (_url, init) => {
    submittedKeys.push(assertSigned(init).get('idempotency-key'));
    return Response.json({ status: 'accepted', provider_message_id: 'local-fake' });
  };
  await Promise.all([runJobs(fake,companyId),runJobs(fake,companyId),runJobs(fake,companyId)]);
  assert.equal(submittedKeys.filter(key => key === queuedJob.id).length, 1);
  assert.equal((await sql`select count(*)::int as n from delivery_attempts where job_id=${queuedJob.id} and status='accepted'`)[0].n, 1);

  const ticket=await createTicket(companyId,requesterId,'requester',{type:'incident',subject:'Restore fixture',description:'Attachment bytes',impact:2,urgency:2});
  const attachment=await addAttachment(companyId,userId,'it_manager',ticket.id,{filename:'proof.txt',contentType:'text/plain',bytes:Buffer.from('bytes-ok'),visibility:'private'});
  await saveAttachmentBytes(attachment.id,Buffer.from('bytes-ok'));
  const formerMember=await addUser('technician');
  const opaqueMetadataId=randomUUID();
  const [historyAsset]=await createAsset(companyId,'admin',{assetTag:'RESTORE-HISTORY',type:'equipment',name:'Former member history',status:'assigned',custodianId:formerMember.id,metadata:{opaque:opaqueMetadataId}});
  await transferAsset(companyId,userId,'admin',historyAsset.id,null,formerMember.id);
  await sql`delete from memberships where company_id=${companyId} and user_id=${formerMember.id}`;
  const problem=await createProblem(companyId,userId,'admin',{number:'PR-RESTORE-1',title:'Restore integrity',description:'Reject foreign ticket references'});
  const backup=await backupCompany(companyId,userId,'admin');
  const backupJson=JSON.stringify(backup);
  assert.doesNotMatch(backupJson,/password_hash|token_hash/);
  const tampered=structuredClone(backup);tampered.manifest.createdAt='2000-01-01T00:00:00.000Z';
  await assert.rejects(()=>restoreCompany(tampered,companyId,userId,'admin'),/signature is invalid/);
  const forged={...backup,checksum:createHash('sha256').update(JSON.stringify(backup.manifest)).digest('hex')};
  await assert.rejects(()=>restoreCompany(forged,companyId,userId,'admin'),/signature is invalid/);
  const session=await createSession(userId);
  const postRestore=(value)=>restoreRoute(new Request(`http://localhost/api/recovery/restore?companyId=${companyId}`,{method:'POST',headers:{cookie:`relay_session=${encodeURIComponent(session)}`,'content-type':'application/json'},body:JSON.stringify(value)}));
  assert.equal((await postRestore(tampered)).status,400);
  const foreignSource=structuredClone(backup);foreignSource.manifest.sourceCompanyId=randomUUID();foreignSource.checksum=signBackupManifest(foreignSource.manifest);
  assert.equal((await postRestore(foreignSource)).status,403);
  await assert.rejects(()=>restoreCompany(backup,randomUUID(),userId,'admin'),/different company/);
  const foreignReference=structuredClone(backup);foreignReference.manifest.tables.problem_tickets=[{problem_id:problem.id,ticket_id:randomUUID(),created_at:new Date().toISOString()}];
  foreignReference.checksum=signBackupManifest(foreignReference.manifest);
  await assert.rejects(()=>restoreCompany(foreignReference,companyId,userId,'admin'),/foreign UUID reference/);
  const [{ password_hash: previousPasswordHash }]=await sql`select password_hash from users where id=${userId}`;
  const restored=await restoreCompany(backup,companyId,userId,'admin');
  const [{ password_hash: restoredPasswordHash }]=await sql`select password_hash from users where id=${userId}`;
  assert.equal(restoredPasswordHash,previousPasswordHash);
  const [restoredHistory]=await sql`select count(*)::int as n from asset_history h join assets a on a.id=h.asset_id where a.company_id=${restored.company} and h.from_custodian_id in (select id from users where email=${formerMember.email})`;
  assert.equal(restoredHistory.n,1);
  const [restoredMetadata]=await sql`select metadata from assets where company_id=${restored.company} and asset_tag='RESTORE-HISTORY'`;
  assert.equal(restoredMetadata.metadata.opaque,opaqueMetadataId);
  assert.equal(restored.attachmentsVerified,1);
  assert.equal(restored.attachmentChecksums[0].sha256,createHash('sha256').update('bytes-ok').digest('hex'));
  const [restoredCompany]=await sql`select count(*)::int as n from companies where id=${restored.company}`;
  assert.equal(restoredCompany.n,1);
  const [bytes]=await sql`select content from attachment_blobs where attachment_id=${restored.attachmentChecksums[0].attachmentId}`;
  assert.equal(Buffer.from(bytes.content,'base64').toString(),'bytes-ok');
  await sql`delete from companies where id=${restored.company}`;
});

test('restored mail remains in delivery history and cannot be sent or retried', async (t) => {
  const { sql, companyId, userId } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  setManagedMailEnv(t);
  await sql`update memberships set role = 'admin' where company_id = ${companyId} and user_id = ${userId}`;

  const eventKey = 'historical-reply';
  const payload = { email: 'fixture@example.invalid', subject: 'Historical reply', text: 'Fictional content' };
  const formatted = prepareMail(payload);
  assert.ok('request' in formatted);
  const [source] = await sql`insert into delivery_jobs
    (company_id, kind, event_key, payload, status, attempts, next_at, managed_request, managed_claim)
    values (${companyId}, 'ticket_reply', ${eventKey}, ${seal(payload)}, 'retry', 1,
      now(), ${seal(formatted.request)}, ${randomUUID()}) returning id`;
  await sql`insert into delivery_attempts (job_id, status, detail)
    values (${source.id}, 'retry', 'Acknowledgement unavailable')`;

  const signedBackup = await backupCompany(companyId, userId, 'admin');
  const restored = await restoreCompany(signedBackup, companyId, userId, 'admin');
  try {
    const [job] = await sql`select id, status, payload, managed_request, managed_claim, managed_receipt_seen,
      next_at > now() as unscheduled from delivery_jobs where company_id = ${restored.company} and event_key = ${eventKey}`;
    assert.ok(job);
    assert.notEqual(job.id, source.id);
    assert.equal(job.status, 'restored');
    assert.equal(job.payload, '');
    assert.equal(job.managed_request, null);
    assert.equal(job.managed_claim, null);
    assert.equal(job.managed_receipt_seen, false);
    assert.equal(job.unscheduled, true);

    let providerCalls = 0;
    const transport = async () => {
      providerCalls++;
      throw new Error('Delivery history must never contact the provider');
    };
    await assert.rejects(retryJob(restored.company, job.id), /Only failed or not-configured jobs may be retried/);
    assert.deepEqual(await runJobs(transport, restored.company), { processed: 0, accepted: 0 });
    assert.equal(providerCalls, 0);
    const [history] = await listJobs(restored.company);
    assert.equal(history.id, job.id);
    assert.equal(history.status, 'restored');
    assert.equal(history.attempts, 1);
    assert.deepEqual(history.deliveryAttempts.map(({ status, detail }) => ({ status, detail })), [
      { status: 'retry', detail: 'Acknowledgement unavailable' },
    ]);
  } finally {
    await sql`delete from companies where id = ${restored.company}`;
  }
});
