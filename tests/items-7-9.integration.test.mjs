import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './integration-support.mjs';
import { createArticle, publishArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { createChange, approveChange, updateChange } from '../lib/changes/service.ts';
import { publicRecoveryJobPrefix, queueMail, seal, unseal } from '../lib/jobs/queue.ts';
import { listJobs, retryJob, runJobs } from '../lib/jobs/worker.ts';
import { assertSigned, setManagedMailEnv } from './managed-mail-fixture.mjs';
import { addAttachment, createTicket } from '../lib/tickets/service.ts';
import { createAsset, transferAsset } from '../lib/assets/service.ts';
import { createSession, getSession, resetPassword } from '../lib/auth/service.ts';
import { cancelCatalogRequest, createCatalogRequest, decideCatalogApproval, ensureDefaultCatalogForms, setCatalogOwner } from '../lib/catalog/service.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { backupCompany, restoreCompany, saveAttachmentBytes, signBackupManifest } from '../lib/recovery/service.ts';
import { createProblem } from '../lib/problems/service.ts';
import { POST as restoreRoute } from '../app/api/recovery/restore/route.ts';
import { POST as createCatalogRoute } from '../app/api/catalog/route.ts';
import { GET as catalogDetailRoute, PATCH as editCatalogRoute } from '../app/api/catalog/[requestId]/route.ts';
import { POST as catalogApprovalRoute } from '../app/api/catalog/[requestId]/approvals/route.ts';
import { PATCH as updatePersonRoute } from '../app/api/people/[userId]/route.ts';
import { GET as ticketDetailRoute } from '../app/api/tickets/[ticketId]/route.ts';
import { POST as breakGlassRoute } from '../app/api/auth/recovery/break-glass/route.ts';
import { POST as requestRecoveryRoute } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetRoute } from '../app/api/auth/recovery/reset/route.ts';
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
  await submitArticleReview(companyId,userId,'admin',article.id,reviewer.id,article.version);
  await assert.rejects(()=>publishArticle(companyId,userId,'admin',article.id,article.version),/independent reviewer/);
  assert.equal((await publishArticle(companyId,reviewer.id,'technician',article.id,article.version)).status,'published');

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
  const payload = { toAddress: 'recipient@example.invalid', subject: 'Fictional reply', body: 'Fixture only' };
  const request = seal(JSON.stringify({ to: [payload.toAddress], subject: payload.subject, text: payload.body }));
  const [retry] = await sql`insert into delivery_jobs
    (company_id, ticket_id, kind, event_key, payload, status, attempts, managed_request, next_at)
    values (${companyId}, ${ticket.id}, 'ticket_reply', 'restore-mail-history', ${seal(payload)}, 'retry', 1, ${request}, now() - interval '1 minute') returning id`;
  await sql`insert into delivery_attempts(job_id, status, detail) values (${retry.id}, 'retry', 'Fixture attempt')`;
  const disabledImport = await addUser('requester');
  await sql`update memberships set active=false, awaiting_invitation=true, invitation_enrollment_blocked=true
    where company_id=${companyId} and user_id=${disabledImport.id}`;
  await sql`insert into people_audit(company_id, actor_user_id, target_user_id, action, details)
    values (${companyId}, ${userId}, ${disabledImport.id}, 'person.awaiting_invitation', '{}')`;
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
  const olderBackup=structuredClone(backup);
  delete olderBackup.manifest.tables.companies[0].recovery_owner_version;
  const legacyImport = olderBackup.manifest.tables.memberships.find(row => row.user_id === disabledImport.id);
  delete legacyImport.awaiting_invitation;
  delete legacyImport.invitation_enrollment_blocked;
  olderBackup.checksum=signBackupManifest(olderBackup.manifest);
  const restored=await restoreCompany(olderBackup,companyId,userId,'admin');
  const [restoredImport] = await sql`select active, awaiting_invitation, invitation_enrollment_blocked from memberships
    where company_id=${restored.company} and user_id=${disabledImport.id}`;
  assert.deepEqual(restoredImport, { active: false, awaiting_invitation: true, invitation_enrollment_blocked: true });
  let providerCalls = 0;
  const counts = await runJobs(async () => {
    providerCalls++;
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-receipt' });
  }, restored.company);
  assert.equal(providerCalls, 0);
  assert.deepEqual(counts, { processed: 0, accepted: 0 });
  const restoredJobs = await listJobs(restored.company);
  const accepted = restoredJobs.find(job => job.eventKey === 'jobs-once-test');
  assert.equal(accepted?.status, 'accepted');
  assert.equal(accepted.providerId, 'local-fake');
  const history = restoredJobs.find(job => job.eventKey === 'restore-mail-history');
  assert.ok(history);
  assert.notEqual(history.id, retry.id);
  assert.equal(history.status, 'restored');
  assert.equal(history.attempts, 1);
  assert.deepEqual(history.deliveryAttempts.map(({ status, detail }) => ({ status, detail })), [
    { status: 'retry', detail: 'Fixture attempt' },
  ]);
  const [state] = await sql`select payload, managed_request, managed_claim, managed_receipt_seen from delivery_jobs where id=${history.id}`;
  assert.deepEqual({ ...state }, { payload: '', managed_request: null, managed_claim: null, managed_receipt_seen: false });
  await assert.rejects(retryJob(restored.company, history.id), /Only failed or not-configured/);
  const [{ password_hash: restoredPasswordHash }]=await sql`select password_hash from users where id=${userId}`;
  assert.equal(restoredPasswordHash,previousPasswordHash);
  const [restoredHistory]=await sql`select count(*)::int as n from asset_history h join assets a on a.id=h.asset_id where a.company_id=${restored.company} and h.from_custodian_id in (select id from users where email=${formerMember.email})`;
  assert.equal(restoredHistory.n,1);
  const [restoredMetadata]=await sql`select metadata from assets where company_id=${restored.company} and asset_tag='RESTORE-HISTORY'`;
  assert.equal(restoredMetadata.metadata.opaque,opaqueMetadataId);
  assert.equal(restored.attachmentsVerified,1);
  assert.equal(restored.attachmentChecksums[0].sha256,createHash('sha256').update('bytes-ok').digest('hex'));
  const [restoredCompany]=await sql`select recovery_owner_version from companies where id=${restored.company}`;
  assert.equal(restoredCompany.recovery_owner_version,0);
  const [bytes]=await sql`select content from attachment_blobs where attachment_id=${restored.attachmentChecksums[0].attachmentId}`;
  assert.equal(Buffer.from(bytes.content,'base64').toString(),'bytes-ok');
  await sql`delete from companies where id=${restored.company}`;
});

function companyRequest(path, companyId, token, method = 'GET', body) {
  return new Request(`http://localhost/api/${path}?companyId=${companyId}`, {
    method,
    headers: { cookie: `relay_session=${encodeURIComponent(token)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('signed restore requires current membership grants and preserves recovery access', async (t) => {
  const { sql, companyId, otherCompanyId, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const previousAdmin = await addUser('admin');
  const removed = await addUser('technician');
  const lostGroup = await addUser('technician');
  const keptGroup = await addUser('technician');
  const pending = await addUser('requester');
  const enrolled = await addUser('requester');
  await sql`update memberships set active=false, awaiting_invitation=true
    where company_id=${companyId} and user_id in (${pending.id}, ${enrolled.id})`;
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${removed.id}, 'technician')`;
  const [group] = await sql`insert into groups (company_id, name, sensitive) values (${companyId}, 'Restricted', true) returning id`;
  await sql`update memberships set group_id=${group.id} where company_id=${companyId} and user_id in (${lostGroup.id}, ${keptGroup.id})`;
  await sql`update companies set owner_email=${previousAdmin.email} where id=${companyId}`;
  await createTicket(companyId, previousAdmin.id, 'admin', {
    type: 'incident', subject: 'Restricted restore fixture', description: 'Fictional record',
    impact: 2, urgency: 2, assigneeId: lostGroup.id, groupId: group.id,
  });
  const backup = await backupCompany(companyId, previousAdmin.id, 'admin');
  const admin = await addUser('admin');
  await sql`update memberships set role='requester' where company_id=${companyId} and user_id=${previousAdmin.id}`;
  await sql`delete from memberships where company_id=${companyId} and user_id=${removed.id}`;
  await sql`update memberships set group_id=null where company_id=${companyId} and user_id=${lostGroup.id}`;
  await sql`update memberships set invitation_enrollment_blocked=true
    where company_id=${companyId} and user_id=${pending.id}`;
  await sql`update memberships set active=true, awaiting_invitation=false
    where company_id=${companyId} and user_id=${enrolled.id}`;
  const enrolledSession = await createSession(enrolled.id);

  const adminSession = await createSession(admin.id);
  const restore = await restoreRoute(companyRequest('recovery/restore', companyId, adminSession, 'POST', backup));
  assert.equal(restore.status, 201);
  const { company: restored } = await restore.json();
  trackCompany(restored);
  assert.equal((await getSession(adminSession, restored))?.membership.role, 'admin');
  const [company] = await sql`select owner_email from companies where id=${restored}`;
  assert.equal(company.owner_email, null);
  const [restoredPending] = await sql`select active, awaiting_invitation, invitation_enrollment_blocked from memberships
    where company_id=${restored} and user_id=${pending.id}`;
  assert.deepEqual(restoredPending, { active: false, awaiting_invitation: true, invitation_enrollment_blocked: true });

  const demotedSession = await createSession(previousAdmin.id);
  const removedSession = await createSession(removed.id);
  const lostGroupSession = await createSession(lostGroup.id);
  const keptGroupSession = await createSession(keptGroup.id);
  const [ticket] = await sql`select id, assignee_id from tickets where company_id=${restored} and subject='Restricted restore fixture'`;
  const readTicket = (token) => ticketDetailRoute(companyRequest(`tickets/${ticket.id}`, restored, token), {
    params: Promise.resolve({ ticketId: ticket.id }),
  });
  const grant = (token, userId = previousAdmin.id) => updatePersonRoute(
    companyRequest(`people/${userId}`, restored, token, 'PATCH', { active: true, role: 'requester' }),
    { params: Promise.resolve({ userId }) },
  );
  assert.equal(await getSession(demotedSession, restored), null);
  assert.equal((await grant(demotedSession)).status, 403);
  assert.ok(await getSession(removedSession, otherCompanyId));
  assert.equal((await readTicket(removedSession)).status, 401);
  assert.equal((await getSession(lostGroupSession, restored))?.membership.role, 'technician');
  assert.equal((await readTicket(lostGroupSession)).status, 404);
  assert.equal((await readTicket(keptGroupSession)).status, 200);
  assert.equal(ticket.assignee_id, null);
  const [history] = await sql`select details from people_audit where company_id=${restored} and action='recovery.restored'`;
  assert.ok(history.details.snapshotMemberships.some((row) => row.user_id === previousAdmin.id && row.role === 'admin'));
  assert.equal((await grant(adminSession)).status, 200);
  assert.equal((await getSession(demotedSession, restored))?.membership.role, 'requester');
  assert.ok(await getSession(enrolledSession, companyId));
  assert.equal(await getSession(enrolledSession, restored), null);
  assert.equal((await grant(adminSession, enrolled.id)).status, 200);
  assert.equal((await getSession(enrolledSession, restored))?.membership.role, 'requester');
  assert.equal((await grant(adminSession, pending.id)).status, 409);
});

test('signed restore keeps current catalog assignments and requires explicit repair of stale approvals', async (t) => {
  const { sql, companyId, requesterId, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const admin = await addUser('admin');
  const repairer = await addUser('it_manager');
  const manager = await addUser('requester');
  const replacement = await addUser('approver');
  const formerOwner = await addUser('approver');
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const forms = await ensureDefaultCatalogForms(companyId);
  await setCatalogOwner(companyId, 'admin', forms.find((form) => form.itemType === 'laptop').id, admin.id);
  await setCatalogOwner(companyId, 'admin', forms.find((form) => form.itemType === 'software').id, formerOwner.id);
  const laptopData = { model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional recovery request' };
  const softwareData = { software: 'Fixture editor', licenseType: 'Team', reason: 'Fictional approval request' };
  const approved = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', laptopData);
  await decideCatalogApproval(companyId, manager.id, 'requester', approved.id, 'manager', 'approved', 1);
  await decideCatalogApproval(companyId, admin.id, 'admin', approved.id, 'service_owner', 'approved', 2);
  await createCatalogRequest(companyId, requesterId, 'requester', 'software', softwareData);
  const backup = await backupCompany(companyId, admin.id, 'admin');
  await sql`update catalog_forms set service_owner_id=${replacement.id} where company_id=${companyId} and item_type='software'`;
  await sql`update catalog_approvals set approver_id=${replacement.id} where company_id=${companyId} and approver_id=${formerOwner.id}`;
  const { company: restored } = await restoreCompany(backup, companyId, admin.id, 'admin');
  trackCompany(restored);

  const adminSession = await createSession(admin.id);
  const managerSession = await createSession(manager.id);
  const repairerSession = await createSession(repairer.id);
  const requesterSession = await createSession(requesterId);
  const formerOwnerSession = await createSession(formerOwner.id);
  const [laptop] = await sql`select id, revision from catalog_requests where company_id=${restored} and item_type='laptop'`;
  const [software] = await sql`select id, revision from catalog_requests where company_id=${restored} and item_type='software'`;
  const params = (requestId) => ({ params: Promise.resolve({ requestId }) });
  const detail = (token, id) => catalogDetailRoute(companyRequest(`catalog/${id}`, restored, token), params(id));
  const approval = (token, id, body) => catalogApprovalRoute(companyRequest(`catalog/${id}/approvals`, restored, token, 'POST', body), params(id));
  const decide = (token, id, stage, revision) => approval(token, id, { stage, decision: 'approved', revision });
  assert.equal((await detail(managerSession, laptop.id)).status, 200);
  assert.equal((await detail(formerOwnerSession, software.id)).status, 404);
  const edit = await editCatalogRoute(companyRequest(`catalog/${laptop.id}`, restored, requesterSession, 'PATCH', {
    formData: { ...laptopData, reason: 'Updated fictional request' }, revision: laptop.revision,
  }), params(laptop.id));
  assert.equal(edit.status, 200);
  assert.equal((await decide(managerSession, laptop.id, 'manager', laptop.revision + 1)).status, 200);
  assert.equal((await decide(adminSession, laptop.id, 'service_owner', laptop.revision + 2)).status, 200);

  assert.equal((await decide(managerSession, software.id, 'manager', software.revision)).status, 200);
  assert.equal((await decide(adminSession, software.id, 'service_owner', software.revision + 1)).status, 403);
  const denied = await (await detail(adminSession, software.id)).json();
  assert.equal(denied.request.revision, software.revision + 1);
  const ownerStage = denied.approvals.find((step) => step.stage === 'service_owner');
  assert.equal(ownerStage.approverId, null);
  assert.equal(ownerStage.decision, 'pending');
  const [softwareForm] = await sql`select id, service_owner_id, requires_configured_owner from catalog_forms where company_id=${restored} and item_type='software'`;
  assert.equal(softwareForm.service_owner_id, null);
  assert.equal(softwareForm.requires_configured_owner, true);
  assert.equal((await approval(repairerSession, software.id, { action: 'repair_inactive' })).status, 409);
  await setCatalogOwner(restored, 'admin', softwareForm.id, repairer.id);
  assert.equal((await approval(repairerSession, software.id, { action: 'repair_inactive' })).status, 409);
  await setCatalogOwner(restored, 'admin', softwareForm.id, replacement.id);
  const repair = await approval(repairerSession, software.id, { action: 'repair_inactive' });
  assert.equal(repair.status, 200);
  assert.deepEqual(await repair.json(), { changed: 1 });
  const repaired = await (await detail(adminSession, software.id)).json();
  const repairedOwner = repaired.approvals.find((step) => step.stage === 'service_owner');
  assert.equal(repairedOwner.approverId, replacement.id);
  const selfDecision = await decide(repairerSession, software.id, 'service_owner', repaired.request.revision);
  assert.equal(selfDecision.status, 400);
  assert.match((await selfDecision.json()).error, /not assigned/);
  assert.equal((await (await detail(adminSession, software.id)).json()).request.revision, repaired.request.revision);
  const repairedOwnerSession = await createSession(repairedOwner.approverId);
  assert.equal((await decide(repairedOwnerSession, software.id, 'service_owner', repaired.request.revision)).status, 200);

  const created = await createCatalogRoute(companyRequest('catalog', restored, requesterSession, 'POST', {
    itemType: 'laptop', formData: laptopData,
  }));
  assert.equal(created.status, 201);
  const { request } = await created.json();
  const fresh = await (await detail(adminSession, request.id)).json();
  assert.equal(fresh.approvals.find((step) => step.stage === 'service_owner').approverId, admin.id);
  const softwareCreated = await createCatalogRoute(companyRequest('catalog', restored, requesterSession, 'POST', {
    itemType: 'software', formData: softwareData,
  }));
  assert.equal(softwareCreated.status, 201);
  const { request: freshSoftware } = await softwareCreated.json();
  const freshSoftwareDetail = await (await detail(adminSession, freshSoftware.id)).json();
  assert.equal(freshSoftwareDetail.approvals.find((step) => step.stage === 'service_owner').approverId, replacement.id);
});

test('a restored form with a stale owner cannot fall back to that former owner', async (t) => {
  const { sql, companyId, userId: admin, requesterId: manager, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const formerOwner = await addUser('approver');
  await sql`update memberships set role='admin', manager_id=${manager} where company_id=${companyId} and user_id=${admin}`;
  const forms = await ensureDefaultCatalogForms(companyId);
  const softwareForm = forms.find((form) => form.itemType === 'software');
  const starterForm = forms.find((form) => form.itemType === 'starter');
  await setCatalogOwner(companyId, 'admin', softwareForm.id, formerOwner.id);
  const backup = await backupCompany(companyId, admin, 'admin');
  await setCatalogOwner(companyId, 'admin', softwareForm.id, admin);
  await setCatalogOwner(companyId, 'admin', starterForm.id, admin);
  const { company: restored } = await restoreCompany(backup, companyId, admin, 'admin');
  trackCompany(restored);
  const session = await createSession(admin);
  const submit = (itemType, formData) => createCatalogRoute(
    companyRequest('catalog', restored, session, 'POST', { itemType, formData }),
  );

  const blocked = await submit('software', { software: 'Fixture editor', licenseType: 'Team', reason: 'Fictional request' });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /configure an active, independent service owner/i);
  const [result] = await sql`select count(*)::int as count from catalog_requests where company_id=${restored} and item_type='software'`;
  assert.equal(result.count, 0);

  const ownerless = await submit('laptop', { model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request' });
  assert.equal(ownerless.status, 201);
  const { request } = await ownerless.json();
  const [owner] = await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='service_owner'`;
  assert.equal(owner.approver_id, formerOwner.id);

  const starterData = { startDate: '2027-01-01', role: 'Support', equipment: 'Laptop' };
  const requesterSession = await createSession(manager);
  const submitStarter = () => createCatalogRoute(companyRequest('catalog', restored, requesterSession, 'POST', {
    itemType: 'starter', formData: starterData,
  }));
  assert.equal((await submitStarter()).status, 409);
  const [restoredStarter] = await sql`select id from catalog_forms where company_id=${restored} and item_type='starter'`;
  await setCatalogOwner(restored, 'admin', restoredStarter.id, admin);
  const configured = await submitStarter();
  assert.equal(configured.status, 201);
  const { request: starter } = await configured.json();
  const stages = await sql`select stage, approver_id from catalog_approvals where request_id=${starter.id}`;
  assert.deepEqual(Object.fromEntries(stages.map(({ stage, approver_id }) => [stage, approver_id])), {
    manager: formerOwner.id,
    service_owner: admin,
  });
});

test('a sole administrator can repair a restored request as its configured service owner', async (t) => {
  const { sql, companyId, requesterId, userId: admin, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const manager = await addUser('requester');
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${admin}`;
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const forms = await ensureDefaultCatalogForms(companyId);
  await setCatalogOwner(companyId, 'admin', forms.find((form) => form.itemType === 'laptop').id, admin);
  const pending = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request',
  });
  const backup = await backupCompany(companyId, admin, 'admin');
  await cancelCatalogRequest(companyId, requesterId, 'requester', pending.id, 'Cancelled in the source company');
  const { company: restored } = await restoreCompany(backup, companyId, admin, 'admin');
  trackCompany(restored);

  const [request] = await sql`select id from catalog_requests where company_id=${restored} and item_type='laptop'`;
  const adminSession = await createSession(admin);
  const managerSession = await createSession(manager.id);
  const params = { params: Promise.resolve({ requestId: request.id }) };
  const approval = (session, body) => catalogApprovalRoute(companyRequest(`catalog/${request.id}/approvals`, restored, session, 'POST', body), params);
  const assignments = async () => Object.fromEntries((await sql`
    select stage, approver_id from catalog_approvals where request_id=${request.id}
  `).map(({ stage, approver_id }) => [stage, approver_id]));
  assert.deepEqual(await assignments(), { manager: null, service_owner: null });
  const repair = await approval(adminSession, { action: 'repair_inactive' });
  assert.equal(repair.status, 200);
  assert.deepEqual(await repair.json(), { changed: 2 });
  assert.deepEqual(await assignments(), { manager: manager.id, service_owner: admin });

  const [repaired] = await sql`select revision from catalog_requests where id=${request.id}`;
  assert.equal((await approval(managerSession, { stage: 'manager', decision: 'approved', revision: repaired.revision })).status, 200);
  assert.equal((await approval(adminSession, { stage: 'service_owner', decision: 'approved', revision: repaired.revision + 1 })).status, 200);
  const [finished] = await sql`select status from catalog_requests where id=${request.id}`;
  assert.equal(finished.status, 'approved');

  const inactiveOwner = await addUser('approver', restored);
  const [restoredForm] = await sql`select id from catalog_forms where company_id=${restored} and item_type='laptop'`;
  await setCatalogOwner(restored, 'admin', restoredForm.id, inactiveOwner.id);
  const newlyPending = await createCatalogRequest(restored, requesterId, 'requester', 'laptop', {
    model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request with inactive assignee',
  });
  await decideCatalogApproval(restored, manager.id, 'requester', newlyPending.id, 'manager', 'approved', 1);
  await sql`update memberships set active=false where company_id=${restored} and user_id=${inactiveOwner.id}`;
  const repairInactive = await catalogApprovalRoute(
    companyRequest(`catalog/${newlyPending.id}/approvals`, restored, adminSession, 'POST', { action: 'repair_inactive' }),
    { params: Promise.resolve({ requestId: newlyPending.id }) },
  );
  assert.equal(repairInactive.status, 200);
  assert.deepEqual(await repairInactive.json(), { changed: 1 });
  const repairedStages = await sql`select stage, approver_id, decision_by from catalog_approvals where request_id=${newlyPending.id}`;
  assert.equal(repairedStages.find((step) => step.stage === 'manager').decision_by, manager.id);
  assert.equal(repairedStages.find((step) => step.stage === 'service_owner').approver_id, admin);
});

test('bulk repair reserves a required service owner before choosing a manager', async (t) => {
  const { sql, companyId, requesterId, userId: operator, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const admin = await addUser('admin');
  const approver = await addUser('approver');
  const pending = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request',
  });
  const backup = await backupCompany(companyId, admin.id, 'admin');
  await setCatalogOwner(companyId, 'admin', pending.formId, admin.id);
  await cancelCatalogRequest(companyId, requesterId, 'requester', pending.id, 'Cancelled in the source company');
  const { company: restored } = await restoreCompany(backup, companyId, admin.id, 'admin');
  trackCompany(restored);

  const [request] = await sql`select id, form_id from catalog_requests where company_id=${restored} and item_type='laptop'`;
  await setCatalogOwner(restored, 'admin', request.form_id, admin.id);
  const params = { params: Promise.resolve({ requestId: request.id }) };
  const assignments = async () => Object.fromEntries((await sql`
    select stage, approver_id from catalog_approvals where request_id=${request.id}
  `).map(({ stage, approver_id }) => [stage, approver_id]));
  assert.deepEqual(await assignments(), { manager: null, service_owner: null });
  const repair = await catalogApprovalRoute(companyRequest(
    `catalog/${request.id}/approvals`, restored, await createSession(operator), 'POST', { action: 'repair_inactive' },
  ), params);
  assert.equal(repair.status, 200);
  assert.deepEqual(await repair.json(), { changed: 2 });
  assert.deepEqual(await assignments(), { manager: approver.id, service_owner: admin.id });
});

async function restoredManagerDeactivation(t, hasReplacement) {
  const { sql, companyId, requesterId, userId: admin, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const manager = await addUser('requester');
  const formerOwner = await addUser('approver');
  const replacement = hasReplacement ? await addUser('approver') : null;
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${admin}`;
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const forms = await ensureDefaultCatalogForms(companyId);
  const formId = forms.find((form) => form.itemType === 'laptop').id;
  await setCatalogOwner(companyId, 'admin', formId, formerOwner.id);
  await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request',
  });
  const backup = await backupCompany(companyId, admin, 'admin');
  await setCatalogOwner(companyId, 'admin', formId, admin);
  await sql`update memberships set active=false where company_id=${companyId} and user_id=${formerOwner.id}`;
  const { company: restored } = await restoreCompany(backup, companyId, admin, 'admin');
  trackCompany(restored);

  const [request] = await sql`select id, form_id from catalog_requests where company_id=${restored} and item_type='laptop'`;
  await setCatalogOwner(restored, 'admin', request.form_id, admin);
  const assignments = async () => Object.fromEntries((await sql`
    select stage, approver_id from catalog_approvals where request_id=${request.id}
  `).map(({ stage, approver_id }) => [stage, approver_id]));
  assert.deepEqual(await assignments(), { manager: manager.id, service_owner: null });

  const adminSession = await createSession(admin);
  const managerSession = await createSession(manager.id);
  const managerRead = () => catalogDetailRoute(
    companyRequest(`catalog/${request.id}`, restored, managerSession),
    { params: Promise.resolve({ requestId: request.id }) },
  );
  assert.equal((await managerRead()).status, 200);
  const deactivate = await updatePersonRoute(
    companyRequest(`people/${manager.id}`, restored, adminSession, 'PATCH', { active: false }),
    { params: Promise.resolve({ userId: manager.id }) },
  );
  assert.equal(deactivate.status, 200);
  assert.equal((await managerRead()).status, 401);
  const [membership] = await sql`select active from memberships where company_id=${restored} and user_id=${manager.id}`;
  assert.equal(membership.active, false);
  assert.deepEqual(await assignments(), { manager: replacement?.id ?? null, service_owner: null });

  if (!replacement) {
    const [entry] = await sql`select actor_user_id, details from catalog_audit
      where request_id=${request.id} and action='catalog.inactive_approver_cleared'`;
    assert.equal(entry.actor_user_id, admin);
    assert.deepEqual(entry.details, { stage: 'manager', from: manager.id, approverId: null });
    return;
  }

  const approval = (token, body) => catalogApprovalRoute(
    companyRequest(`catalog/${request.id}/approvals`, restored, token, 'POST', body),
    { params: Promise.resolve({ requestId: request.id }) },
  );
  const repair = await approval(adminSession, { action: 'repair_inactive' });
  assert.equal(repair.status, 200);
  assert.deepEqual(await repair.json(), { changed: 1 });
  assert.deepEqual(await assignments(), { manager: replacement.id, service_owner: admin });

  const [repaired] = await sql`select revision from catalog_requests where id=${request.id}`;
  const replacementSession = await createSession(replacement.id);
  assert.equal((await approval(replacementSession, { stage: 'manager', decision: 'approved', revision: repaired.revision })).status, 200);
  assert.equal((await approval(adminSession, { stage: 'service_owner', decision: 'approved', revision: repaired.revision + 1 })).status, 200);
}

test('People deactivation reserves the required owner when replacing a restored manager', (t) => restoredManagerDeactivation(t, true));
test('People deactivation revokes a restored manager without an independent replacement', (t) => restoredManagerDeactivation(t, false));

test('bulk repair can recover an ownerless request with a sole administrator', async (t) => {
  const { sql, companyId, requesterId, userId: admin, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const manager = await addUser('requester');
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${admin}`;
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const pending = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    model: 'Fixture laptop', startDate: '2027-01-01', reason: 'Fictional request',
  });
  const backup = await backupCompany(companyId, admin, 'admin');
  await cancelCatalogRequest(companyId, requesterId, 'requester', pending.id, 'Cancelled in the source company');
  const { company: restored } = await restoreCompany(backup, companyId, admin, 'admin');
  trackCompany(restored);

  const [request] = await sql`select id, form_id from catalog_requests where company_id=${restored} and item_type='laptop'`;
  const params = { params: Promise.resolve({ requestId: request.id }) };
  const approval = (token, body) => catalogApprovalRoute(
    companyRequest(`catalog/${request.id}/approvals`, restored, token, 'POST', body), params,
  );
  const adminSession = await createSession(admin);
  const managerSession = await createSession(manager.id);
  const assignments = async () => Object.fromEntries((await sql`
    select stage, approver_id from catalog_approvals where request_id=${request.id}
  `).map(({ stage, approver_id }) => [stage, approver_id]));
  assert.deepEqual(await assignments(), { manager: null, service_owner: null });
  const repair = await approval(adminSession, { action: 'repair_inactive' });
  assert.equal(repair.status, 200);
  assert.deepEqual(await repair.json(), { changed: 2 });
  assert.deepEqual(await assignments(), { manager: manager.id, service_owner: admin });
  const [audit] = await sql`select actor_user_id, details from catalog_audit
    where request_id=${request.id} and action='catalog.inactive_approver_reassigned'
      and details->>'stage'='service_owner'`;
  assert.equal(audit.actor_user_id, admin);
  assert.equal(audit.details.approverId, admin);

  const [repaired] = await sql`select revision from catalog_requests where id=${request.id}`;
  assert.equal((await approval(managerSession, { stage: 'manager', decision: 'approved', revision: repaired.revision })).status, 200);
  assert.equal((await approval(adminSession, { stage: 'service_owner', decision: 'approved', revision: repaired.revision + 1 })).status, 200);
  const [finished] = await sql`select r.status, f.service_owner_id, f.requires_configured_owner
    from catalog_requests r join catalog_forms f on f.id=r.form_id where r.id=${request.id}`;
  assert.deepEqual(finished, { status: 'approved', service_owner_id: null, requires_configured_owner: false });
});

test('break-glass recovery rejects superseded and unbound grants', async (t) => {
  const { sql, companyId, userId, addUser } = await fixture(t);
  process.env.RELAY_RECOVERY_SECRET = 'isolated-break-glass-secret-for-integration-tests';
  process.env.RELAY_PUBLIC_URL = 'https://relay.example.test';
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  const settingsSession = await createSession(userId);
  const formerOwner = await addUser('admin');
  const currentOwner = await addUser('requester');

  async function setOwner(ownerEmail) {
    const response = await recordOwnerRoute(new Request(`http://localhost/api/recovery/owner?companyId=${companyId}`, {
      method: 'POST',
      headers: { cookie: `relay_session=${encodeURIComponent(settingsSession)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ownerEmail }),
    }));
    assert.equal(response.status, 200);
  }

  async function issueGrant(email) {
    const response = await breakGlassRoute(new Request('http://localhost/api/auth/recovery/break-glass', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.RELAY_RECOVERY_SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({ companyId }),
    }));
    assert.equal(response.status, 202);
    const jobs = await sql`select payload from delivery_jobs where company_id=${companyId} and event_key like 'break-glass:%'`;
    const mail = jobs.map(({ payload }) => unseal(payload)).find((message) => message.email === email);
    assert.ok(mail);
    return new URL(mail.actionUrl).searchParams.get('token');
  }

  const accountState = async (id) => (await sql`
    select u.password_hash, u.password_changed_at, u.active as user_active,
      m.role, m.active as membership_active
    from users u join memberships m on m.user_id=u.id
    where u.id=${id} and m.company_id=${companyId}
  `)[0];

  await setOwner(formerOwner.email);
  const supersededGrant = await issueGrant(formerOwner.email);
  await setOwner(currentOwner.email);
  await sql`update memberships set role='requester' where company_id=${companyId} and user_id=${formerOwner.id}`;
  const formerAccount = await accountState(formerOwner.id);
  const password = 'Fictional recovery password phrase';
  assert.equal(await resetPassword(supersededGrant, password), false);
  assert.deepEqual(await accountState(formerOwner.id), formerAccount);

  await setOwner(formerOwner.email);
  assert.equal(await resetPassword(supersededGrant, password), false, 'restoring the address leaves old grants invalid');
  assert.deepEqual(await accountState(formerOwner.id), formerAccount);
  await setOwner(currentOwner.email);

  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where token_hash=${tokenDigest(supersededGrant)}`;
  const requested = await requestRecoveryRoute(new Request('http://localhost/api/auth/recovery/request', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: formerOwner.email }),
  }));
  assert.equal(requested.status, 200);
  assert.deepEqual(await requested.json(), { ok: true });
  const publicJobs = await sql`select payload from delivery_jobs
    where company_id=${companyId} and kind='password_reset' and event_key like ${publicRecoveryJobPrefix + '%'}`;
  assert.equal(publicJobs.length, 1, 'the former owner can request ordinary recovery after the cooldown');
  const publicMail = unseal(publicJobs[0].payload);
  assert.equal(publicMail.email, formerOwner.email);
  const publicGrant = new URL(publicMail.actionUrl).searchParams.get('token');
  assert.ok(publicGrant);
  assert.equal(await resetPassword(supersededGrant, password), false);
  assert.deepEqual(await accountState(formerOwner.id), formerAccount);
  assert.equal(await resetPassword(publicGrant, password), true);
  assert.equal((await accountState(formerOwner.id)).role, 'requester');

  const legacyGrant = randomUUID();
  const [legacy] = await sql`insert into recovery_tokens (user_id, token_hash, expires_at)
    values (${currentOwner.id}, ${tokenDigest(legacyGrant)}, now() + interval '1 hour') returning id`;
  await sql`insert into people_audit (company_id, actor_user_id, target_user_id, action, details)
    values (${companyId}, ${currentOwner.id}, ${currentOwner.id}, 'recovery.break_glass_requested', ${sql.json({ recoveryTokenId: legacy.id })})`;
  const currentAccount = await accountState(currentOwner.id);
  assert.equal(await resetPassword(legacyGrant, password), false);
  assert.deepEqual(await accountState(currentOwner.id), currentAccount);

  const currentGrant = await issueGrant(currentOwner.email);
  assert.equal(await resetPassword(currentGrant, password), true);
  assert.equal(await resetPassword(currentGrant, password), false);
  const recovered = await accountState(currentOwner.id);
  assert.equal(recovered.role, 'admin');
  assert.notEqual(recovered.password_hash, currentAccount.password_hash);

  async function assertResetRejectsAfterCompanyUpdate(updateCompany) {
    const owner = await addUser('requester');
    await setOwner(owner.email);
    const token = await issueGrant(owner.email);
    await sql`update users set active=false where id=${owner.id}`;
    await sql`update memberships set active=false where company_id=${companyId} and user_id=${owner.id}`;
    const before = await accountState(owner.id);

    let reset;
    let settled;
    try {
      await sql.begin(async (tx) => {
        await updateCompany(tx);
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        reset = resetRoute(new Request('http://localhost/api/auth/recovery/reset', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, password }),
        }));
        let finished = false;
        const markFinished = () => { finished = true; };
        settled = reset.then(markFinished, markFinished);

        // Observe the company read from a separate connection while the update is uncommitted.
        const deadline = performance.now() + 5_000;
        while (!finished && performance.now() < deadline) {
          const [waiter] = await sql`
            select pid from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like 'select% from "companies"%'
              and ${pid}::int = any(pg_blocking_pids(pid))
          `;
          if (waiter) return;
          await delay(20);
        }
        assert.fail('Expected the reset company read to wait for the pending company update');
      });
    } finally {
      // Let the handler finish after commit or rollback before cleaning up the fixture.
      await settled;
    }

    const response = await reset;
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Invalid or expired token' });
    assert.deepEqual(await accountState(owner.id), before);
  }

  await t.test('reset waits for owner replacement and rejects the former owner grant', async () => {
    await assertResetRejectsAfterCompanyUpdate((tx) => tx`
      update companies set owner_email=${currentOwner.email} where id=${companyId}
    `);
  });

  await t.test('reset waits for company deactivation and rejects the owner grant', async () => {
    await assertResetRejectsAfterCompanyUpdate((tx) => tx`
      update companies set active=false where id=${companyId}
    `);
  });
});
