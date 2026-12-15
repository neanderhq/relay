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
import { tokenDigest } from '../lib/auth/crypto.ts';
import { backupCompany, restoreCompany, saveAttachmentBytes, signBackupManifest } from '../lib/recovery/service.ts';
import { createProblem } from '../lib/problems/service.ts';
import { createCatalogRequest, decideCatalogApproval, ensureDefaultCatalogForms, reassignCatalogApproval, setCatalogOwner } from '../lib/catalog/service.ts';
import { POST as createCatalogRoute } from '../app/api/catalog/route.ts';
import { POST as catalogApprovalRoute } from '../app/api/catalog/[requestId]/approvals/route.ts';
import { GET as getCatalogRoute, PATCH as editCatalogRoute } from '../app/api/catalog/[requestId]/route.ts';
import { PATCH as updatePersonRoute } from '../app/api/people/[userId]/route.ts';
import { GET as getTicketRoute, PATCH as updateTicketRoute } from '../app/api/tickets/[ticketId]/route.ts';
import { POST as restoreRoute } from '../app/api/recovery/restore/route.ts';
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
  const payload = { toAddress: 'recipient@example.invalid', subject: 'Fictional reply', body: 'Fixture only' };
  const request = seal(JSON.stringify({ to: [payload.toAddress], subject: payload.subject, text: payload.body }));
  const [retry] = await sql`insert into delivery_jobs
    (company_id, ticket_id, kind, event_key, payload, status, attempts, managed_request, next_at)
    values (${companyId}, ${ticket.id}, 'ticket_reply', 'restore-mail-history', ${seal(payload)}, 'retry', 1, ${request}, now() - interval '1 minute') returning id`;
  await sql`insert into delivery_attempts(job_id, status, detail) values (${retry.id}, 'retry', 'Fixture attempt')`;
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
  olderBackup.checksum=signBackupManifest(olderBackup.manifest);
  const restored=await restoreCompany(olderBackup,companyId,userId,'admin');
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

test('signed restore reauthorizes memberships and clears stale catalog assignments', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const removed = await addUser('requester');
  const formerApprover = await addUser('approver');
  const currentApprover = await addUser('approver');
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  await sql`insert into memberships (company_id,user_id,role) values (${otherCompanyId},${removed.id},'requester')`;
  await sql`update memberships set manager_id=${formerApprover.id} where company_id=${companyId} and user_id=${requesterId}`;
  await sql`update companies set owner_email=(select email from users where id=${userId}) where id=${companyId}`;
  const ticket = await createTicket(companyId, removed.id, 'requester', {
    type: 'incident', subject: 'Recovery fixture', description: 'Saved ticket', impact: 2, urgency: 2,
  });
  await sql`update tickets set assignee_id=${userId},status='resolved' where id=${ticket.id}`;
  const formData = { model: 'Test laptop', startDate: '2027-01-10', reason: 'Fixture' };
  const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', formData);
  const [manager] = await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='manager'`;
  assert.equal(manager.approver_id, formerApprover.id);
  const backup = await backupCompany(companyId, userId, 'admin');

  const recoveryAdmin = await addUser('admin');
  await reassignCatalogApproval(companyId, recoveryAdmin.id, 'admin', request.id, 'manager', currentApprover.id);
  await sql`update memberships set role='requester' where company_id=${companyId} and user_id=${userId}`;
  await sql`delete from memberships where company_id=${companyId} and user_id=${removed.id}`;
  await sql`update memberships set manager_id=${currentApprover.id} where company_id=${companyId} and user_id=${requesterId}`;
  await assert.rejects(() => restoreCompany(backup, companyId, userId, 'admin'), /Only active source administrators/);
  const [adminSession, demotedSession, removedSession, requesterSession, formerApproverSession] =
    await Promise.all([recoveryAdmin.id, userId, removed.id, requesterId, formerApprover.id].map(createSession));
  const call = (path, company, session, method = 'GET', body) => new Request(`http://localhost/api/${path}?companyId=${company}`, {
    method, headers: { cookie: `relay_session=${encodeURIComponent(session)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const restored = await restoreRoute(call('recovery/restore', companyId, adminSession, 'POST', backup));
  assert.equal(restored.status, 201);
  const { company } = await restored.json();
  trackCompany(company);
  const [restoredTicket] = await sql`select id,version,assignee_id from tickets where company_id=${company}`;
  const [restoredRequest] = await sql`select id,revision from catalog_requests where company_id=${company}`;
  const ticketParams = { params: Promise.resolve({ ticketId: restoredTicket.id }) };
  const catalogParams = { params: Promise.resolve({ requestId: restoredRequest.id }) };
  const ticketPath = `tickets/${restoredTicket.id}`;
  const catalogPath = `catalog/${restoredRequest.id}`;
  const ownerPath = 'recovery/owner';

  assert.equal((await getOwnerRoute(call(ownerPath, company, demotedSession))).status, 403);
  assert.ok(await getSession(removedSession, otherCompanyId));
  assert.equal((await getTicketRoute(call(ticketPath, company, removedSession), ticketParams)).status, 401);
  const owner = await getOwnerRoute(call(ownerPath, company, adminSession));
  assert.equal(owner.status, 200);
  assert.equal((await owner.json()).ownerEmail, null);
  assert.equal(restoredTicket.assignee_id, null);
  assert.equal((await updateTicketRoute(call(ticketPath, company, adminSession, 'PATCH', {
    version: restoredTicket.version, status: 'reopened',
  }), ticketParams)).status, 200);
  const [audit] = await sql`select details from people_audit where company_id=${company} and action='recovery.restored'`;
  assert.ok(audit.details.snapshotMemberships.some((member) => member.user_id === userId && member.role === 'admin'));
  assert.ok(audit.details.snapshotCatalogAssignments.some((assignment) => assignment.approverId === formerApprover.id));

  assert.equal((await getCatalogRoute(call(catalogPath, company, formerApproverSession), catalogParams)).status, 404);
  assert.equal((await catalogApprovalRoute(call(`${catalogPath}/approvals`, company, formerApproverSession, 'POST', {
    stage: 'manager', decision: 'approved', revision: restoredRequest.revision,
  }), catalogParams)).status, 403);
  const newFormData = { ...formData, reason: 'Updated recovery fixture' };
  const edit = await editCatalogRoute(call(catalogPath, company, requesterSession, 'PATCH', {
    formData: newFormData, revision: restoredRequest.revision,
  }), catalogParams);
  assert.equal(edit.status, 200);
  const { request: edited } = await edit.json();
  assert.deepEqual(edited.formData, newFormData);
  assert.equal(edited.revision, restoredRequest.revision + 1);
  const [notice] = await sql`select count(*)::int as count from delivery_jobs where company_id=${company} and kind='approval' and status<>'restored'`;
  assert.equal(notice.count, 0);
  assert.equal((await catalogApprovalRoute(call(`${catalogPath}/approvals`, company, adminSession, 'POST', {
    action: 'reassign', stage: 'manager', approverId: currentApprover.id,
  }), catalogParams)).status, 200);
  const [reassigned] = await sql`select revision from catalog_requests where id=${restoredRequest.id}`;
  await sql`update memberships set active=false where company_id=${company} and user_id=${currentApprover.id}`;
  const inactiveManagerEdit = await editCatalogRoute(call(catalogPath, company, requesterSession, 'PATCH', {
    formData: { ...newFormData, reason: 'Edited while the manager was inactive' }, revision: reassigned.revision,
  }), catalogParams);
  assert.equal(inactiveManagerEdit.status, 200);
  assert.equal((await inactiveManagerEdit.json()).request.revision, reassigned.revision + 1);
  const [persisted] = await sql`select revision,form_data from catalog_requests where id=${restoredRequest.id}`;
  assert.equal(persisted.revision, reassigned.revision + 1);
  assert.equal(persisted.form_data.reason, 'Edited while the manager was inactive');
  const [inactiveNotice] = await sql`select count(*)::int as count from delivery_jobs
    where company_id=${company} and kind='approval' and event_key like ${`approval:${restoredRequest.id}:manager:${persisted.revision}:%`}`;
  assert.equal(inactiveNotice.count, 0);
  assert.equal((await catalogApprovalRoute(call(`${catalogPath}/approvals`, company, adminSession, 'POST', {
    action: 'reassign', stage: 'manager', approverId: formerApprover.id,
  }), catalogParams)).status, 200);
  const [readyForApproval] = await sql`select revision from catalog_requests where id=${restoredRequest.id}`;
  assert.equal((await catalogApprovalRoute(call(`${catalogPath}/approvals`, company, formerApproverSession, 'POST', {
    stage: 'manager', decision: 'approved', revision: readyForApproval.revision,
  }), catalogParams)).status, 200);

  const grant = await updatePersonRoute(call(`people/${removed.id}`, company, adminSession, 'PATCH', {
    active: true, role: 'requester',
  }), { params: Promise.resolve({ userId: removed.id }) });
  assert.equal(grant.status, 200);
  assert.equal((await getTicketRoute(call(ticketPath, company, removedSession), ticketParams)).status, 200);
});

test('signed restore supports pending approvals and explicit repair for fresh approvals', async (t) => {
  const { sql, companyId, userId, requesterId, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const manager = await addUser('requester');
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const formData = {
    model: 'Test laptop', startDate: '2027-01-10', reason: 'Approval continuity fixture',
  };
  const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', formData);
  const previouslyApproved = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    ...formData, reason: 'Approved before backup',
  });
  await decideCatalogApproval(companyId, manager.id, 'requester', previouslyApproved.id, 'manager', 'approved', previouslyApproved.revision);
  await decideCatalogApproval(companyId, userId, 'admin', previouslyApproved.id, 'service_owner', 'approved', previouslyApproved.revision + 1);
  const backup = await backupCompany(companyId, userId, 'admin');
  const { company } = await restoreCompany(backup, companyId, userId, 'admin');
  trackCompany(company);
  const [restored] = await sql`select id,revision from catalog_requests where company_id=${company} and status='pending_approval'`;
  assert.notEqual(restored.id, request.id);
  const [managerSession, adminSession] = await Promise.all([manager.id, userId].map(createSession));
  assert.equal((await getSession(managerSession, company)).membership.role, 'requester');
  const params = { params: Promise.resolve({ requestId: restored.id }) };
  const path = `http://localhost/api/catalog/${restored.id}`;
  const detail = await getCatalogRoute(new Request(`${path}?companyId=${company}`, {
    headers: { cookie: `relay_session=${encodeURIComponent(managerSession)}` },
  }), params);
  assert.equal(detail.status, 200);
  const { approvals } = await detail.json();
  assert.equal(approvals.find(({ stage }) => stage === 'manager').approverId, manager.id);
  assert.equal(approvals.find(({ stage }) => stage === 'service_owner').approverId, userId);
  const approvalAction = (requestId, session, body) => catalogApprovalRoute(new Request(`http://localhost/api/catalog/${requestId}/approvals?companyId=${company}`, {
    method: 'POST',
    headers: { cookie: `relay_session=${encodeURIComponent(session)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ requestId }) });
  const approve = (session, stage, revision, requestId = restored.id) =>
    approvalAction(requestId, session, { stage, decision: 'approved', revision });
  const managerDecision = await approve(managerSession, 'manager', restored.revision);
  assert.equal(managerDecision.status, 200);
  assert.equal((await managerDecision.json()).approval.decisionBy, manager.id);
  const ownerDecision = await approve(adminSession, 'service_owner', restored.revision + 1);
  assert.equal(ownerDecision.status, 200);
  assert.equal((await ownerDecision.json()).approval.decisionBy, userId);
  const [approved] = await sql`select status from catalog_requests where id=${restored.id}`;
  assert.equal(approved.status, 'approved');

  const [restoredApproved] = await sql`select id,revision from catalog_requests
    where company_id=${company} and form_data->>'reason'='Approved before backup'`;
  const requesterSession = await createSession(requesterId);
  const edited = await editCatalogRoute(new Request(`http://localhost/api/catalog/${restoredApproved.id}?companyId=${company}`, {
    method: 'PATCH',
    headers: { cookie: `relay_session=${encodeURIComponent(requesterSession)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ formData: { ...formData, reason: 'Needs fresh approval' }, revision: restoredApproved.revision }),
  }), { params: Promise.resolve({ requestId: restoredApproved.id }) });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).request.status, 'pending_approval');
  const unassigned = await sql`select approver_id,decision_by from catalog_approvals where request_id=${restoredApproved.id}`;
  assert.deepEqual([...unassigned], [
    { approver_id: null, decision_by: null }, { approver_id: null, decision_by: null },
  ]);

  const repaired = await approvalAction(restoredApproved.id, adminSession, { action: 'repair_inactive' });
  assert.equal(repaired.status, 200);
  assert.deepEqual(await repaired.json(), { changed: 2 });
  const [ready] = await sql`select revision from catalog_requests where id=${restoredApproved.id}`;
  const freshManagerDecision = await approve(managerSession, 'manager', ready.revision, restoredApproved.id);
  assert.equal(freshManagerDecision.status, 200);
  assert.equal((await freshManagerDecision.json()).approval.decisionBy, manager.id);
  const freshOwnerDecision = await approve(adminSession, 'service_owner', ready.revision + 1, restoredApproved.id);
  assert.equal(freshOwnerDecision.status, 200);
  const { approval: freshOwner } = await freshOwnerDecision.json();
  assert.equal(freshOwner.approverId, userId);
  assert.equal(freshOwner.decisionBy, userId);
  const [approvedAgain] = await sql`select status from catalog_requests where id=${restoredApproved.id}`;
  assert.equal(approvedAgain.status, 'approved');

  await sql`update memberships set manager_id=null where company_id=${companyId} and user_id=${requesterId}`;
  const { company: withoutDesignation } = await restoreCompany(backup, companyId, userId, 'admin');
  trackCompany(withoutDesignation);
  const restoredAssignments = await sql`select a.stage,a.approver_id from catalog_approvals a
    join catalog_requests r on r.id=a.request_id
    where a.company_id=${withoutDesignation} and r.status='pending_approval' order by a.stage`;
  assert.deepEqual([...restoredAssignments], [
    { stage: 'manager', approver_id: null },
    { stage: 'service_owner', approver_id: userId },
  ]);
});

test('signed restore keeps only current and eligible configured catalog owners', async (t) => {
  const { sql, companyId, userId, requesterId, addUser, trackCompany } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  const manager = await addUser('requester');
  const savedOwner = await addUser('approver');
  const replacementOwner = await addUser('approver');
  const demotedOwner = await addUser('approver');
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const forms = await ensureDefaultCatalogForms(companyId);
  const laptopForm = forms.find(({ itemType }) => itemType === 'laptop');
  const softwareForm = forms.find(({ itemType }) => itemType === 'software');
  const starterForm = forms.find(({ itemType }) => itemType === 'starter');
  await setCatalogOwner(companyId, 'admin', laptopForm.id, savedOwner.id);
  await setCatalogOwner(companyId, 'admin', softwareForm.id, savedOwner.id);
  await setCatalogOwner(companyId, 'admin', starterForm.id, demotedOwner.id);
  const backup = await backupCompany(companyId, userId, 'admin');
  await setCatalogOwner(companyId, 'admin', softwareForm.id, replacementOwner.id);
  await sql`update memberships set role='requester' where company_id=${companyId} and user_id=${demotedOwner.id}`;
  const { company } = await restoreCompany(backup, companyId, userId, 'admin');
  trackCompany(company);
  const [restoredStarterForm] = await sql`select service_owner_id from catalog_forms where company_id=${company} and item_type='starter'`;
  assert.equal(restoredStarterForm.service_owner_id, null);
  const requesterSession = await createSession(requesterId);
  const savedOwnerSession = await createSession(savedOwner.id);
  const assignments = async (itemType, formData) => {
    const created = await createCatalogRoute(new Request(`http://localhost/api/catalog?companyId=${company}`, {
      method: 'POST',
      headers: { cookie: `relay_session=${encodeURIComponent(requesterSession)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ itemType, formData }),
    }));
    assert.equal(created.status, 201);
    const { request } = await created.json();
    const params = { params: Promise.resolve({ requestId: request.id }) };
    const detail = await getCatalogRoute(new Request(`http://localhost/api/catalog/${request.id}?companyId=${company}`, {
      headers: { cookie: `relay_session=${encodeURIComponent(savedOwnerSession)}` },
    }), params);
    const steps = await sql`select stage,approver_id from catalog_approvals where request_id=${request.id} order by stage`;
    return { steps: [...steps], savedOwnerAccess: detail.status };
  };
  assert.deepEqual(await assignments('laptop', { model: 'Test laptop', startDate: '2027-01-10', reason: 'Unchanged owner' }), {
    steps: [{ stage: 'manager', approver_id: manager.id }, { stage: 'service_owner', approver_id: savedOwner.id }],
    savedOwnerAccess: 200,
  });
  assert.deepEqual(await assignments('software', { software: 'Test editor', licenseType: 'Standard', reason: 'Superseded owner' }), {
    steps: [{ stage: 'manager', approver_id: manager.id }, { stage: 'service_owner', approver_id: userId }],
    savedOwnerAccess: 404,
  });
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
