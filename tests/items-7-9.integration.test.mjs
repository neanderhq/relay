import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { fixture } from './integration-support.mjs';
import { createArticle, publishArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { createChange, approveChange, updateChange } from '../lib/changes/service.ts';
import { queueMail, seal, unseal } from '../lib/jobs/queue.ts';
import { listJobs, retryJob, runJobs } from '../lib/jobs/worker.ts';
import { assertSigned, setManagedMailEnv } from './managed-mail-fixture.mjs';
import { addAttachment, createTicket, updateTicket } from '../lib/tickets/service.ts';
import { createCatalogRequest, decideCatalogApproval, getCatalogRequest, listCatalogForms, reassignCatalogApproval, setCatalogOwner } from '../lib/catalog/service.ts';
import { createAsset, transferAsset } from '../lib/assets/service.ts';
import { createSession, getSession, resetPassword } from '../lib/auth/service.ts';
import { backupCompany, restoreCompany, saveAttachmentBytes, signBackupManifest } from '../lib/recovery/service.ts';
import { createProblem } from '../lib/problems/service.ts';
import { POST as restoreRoute } from '../app/api/recovery/restore/route.ts';
import { POST as breakGlassRoute } from '../app/api/auth/recovery/break-glass/route.ts';
import { POST as recordOwnerRoute } from '../app/api/recovery/owner/route.ts';
import { GET as getOwnerRoute } from '../app/api/recovery/owner/route.ts';
import { PATCH as updatePersonRoute } from '../app/api/people/[userId]/route.ts';
import { GET as getTicketRoute, PATCH as updateTicketRoute } from '../app/api/tickets/[ticketId]/route.ts';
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
  const restored=await restoreCompany(backup,companyId,userId,'admin');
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
  const [restoredCompany]=await sql`select count(*)::int as n from companies where id=${restored.company}`;
  assert.equal(restoredCompany.n,1);
  const [bytes]=await sql`select content from attachment_blobs where attachment_id=${restored.attachmentChecksums[0].attachmentId}`;
  assert.equal(Buffer.from(bytes.content,'base64').toString(),'bytes-ok');
  await sql`delete from companies where id=${restored.company}`;
});

test('company restore reauthorizes access and keeps tickets workable', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  const demoted = await addUser('admin');
  const deactivated = await addUser('technician');
  const removed = await addUser('technician');
  const promoted = await addUser('requester');
  const unchanged = await addUser('technician');
  const moved = await addUser('technician');
  const [group] = await sql`insert into groups (company_id,name,sensitive) values (${companyId},'Private queue',true) returning id`;
  await sql`update memberships set group_id=${group.id} where company_id=${companyId} and user_id in (${unchanged.id},${moved.id})`;
  await sql`update companies set owner_email=${demoted.email} where id=${companyId}`;
  for (const member of [deactivated, removed]) {
    await sql`insert into memberships (company_id,user_id,role) values (${otherCompanyId},${member.id},'requester')`;
  }

  const input = { type: 'incident', description: 'Synthetic recovery record', impact: 2, urgency: 2 };
  await createTicket(companyId, userId, 'admin', { ...input, subject: 'Reassign during recovery', assigneeId: demoted.id });
  await createTicket(companyId, userId, 'admin', { ...input, subject: 'Keep eligible assignment', assigneeId: unchanged.id, groupId: group.id });
  await createTicket(companyId, userId, 'admin', { ...input, subject: 'Clear restricted assignment', assigneeId: moved.id, groupId: group.id });
  const sensitiveTicket = await createTicket(companyId, promoted.id, 'requester', { ...input, subject: 'Private queue record' });
  await sql`update tickets set group_id=${group.id} where id=${sensitiveTicket.id}`;
  for (const status of ['resolved', 'closed']) {
    const ticket = await createTicket(companyId, requesterId, 'requester', { ...input, subject: `Reopen ${status} ticket` });
    await updateTicket(companyId, userId, 'admin', ticket.id, {
      version: ticket.version, status, assigneeId: demoted.id, resolution: 'Completed before backup',
    });
  }
  const backup = await backupCompany(companyId, userId, 'admin');

  const request = (path, company, token, method = 'GET', body) => new Request(`http://localhost/api/${path}?companyId=${company}`, {
    method, headers: { cookie: `relay_session=${encodeURIComponent(token)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const updatePerson = (company, token, target, body) => updatePersonRoute(request(`people/${target}`, company, token, 'PATCH', body), { params: Promise.resolve({ userId: target }) });
  const ticketRequest = (route, company, token, ticketId, method, body) => route(request(`tickets/${ticketId}`, company, token, method, body), { params: Promise.resolve({ ticketId }) });
  const sourceToken = await createSession(userId);
  const inactiveToken = await createSession(deactivated.id);
  const removedToken = await createSession(removed.id);
  assert.equal((await updatePerson(companyId, sourceToken, demoted.id, { role: 'requester' })).status, 200);
  assert.equal((await updatePerson(companyId, sourceToken, deactivated.id, { active: false })).status, 200);
  assert.equal((await sql`select active from memberships where company_id=${companyId} and user_id=${deactivated.id}`)[0].active, false);
  await sql`delete from memberships where company_id=${companyId} and user_id=${removed.id}`;
  assert.ok(await getSession(inactiveToken, otherCompanyId));
  assert.ok(await getSession(removedToken, otherCompanyId));
  assert.equal((await updatePerson(companyId, sourceToken, promoted.id, { role: 'technician' })).status, 200);
  assert.equal((await updatePerson(companyId, sourceToken, moved.id, { groupId: null })).status, 200);
  const promotedToken = await createSession(promoted.id);
  assert.equal((await ticketRequest(getTicketRoute, companyId, promotedToken, sensitiveTicket.id)).status, 404);
  const demotedToken = await createSession(demoted.id);
  await assert.rejects(() => restoreCompany(backup, companyId, demoted.id, 'admin'), /current administrators/);

  const recoveryAdmin = await addUser('admin');
  const recoveryToken = await createSession(recoveryAdmin.id);
  const response = await restoreRoute(request('recovery/restore', companyId, recoveryToken, 'POST', backup));
  assert.equal(response.status, 201);
  const { company: restored } = await response.json();
  try {
    const [open] = await sql`select id,version,assignee_id from tickets where company_id=${restored} and subject='Reassign during recovery'`;
    const [eligible] = await sql`select id,assignee_id from tickets where company_id=${restored} and subject='Keep eligible assignment'`;
    const [restricted] = await sql`select id,assignee_id from tickets where company_id=${restored} and subject='Clear restricted assignment'`;
    const [sensitive] = await sql`select id from tickets where company_id=${restored} and subject='Private queue record'`;
    assert.equal(open.assignee_id, null);
    assert.equal(eligible.assignee_id, unchanged.id);
    assert.equal(restricted.assignee_id, null);
    assert.equal((await ticketRequest(getTicketRoute, restored, await createSession(unchanged.id), eligible.id)).status, 200);
    assert.equal((await ticketRequest(getTicketRoute, restored, await createSession(moved.id), restricted.id)).status, 404);
    assert.equal((await ticketRequest(getTicketRoute, restored, inactiveToken, open.id)).status, 401);
    assert.equal((await ticketRequest(getTicketRoute, restored, removedToken, open.id)).status, 401);
    assert.equal((await ticketRequest(getTicketRoute, restored, promotedToken, sensitive.id)).status, 401);
    assert.equal((await updatePerson(restored, demotedToken, demoted.id, { role: 'admin', active: true })).status, 403);

    const [assignment] = await sql`select details from ticket_audit where ticket_id=${open.id} and action='ticket.restore_assignment_cleared'`;
    assert.equal(assignment.details.previousAssigneeId, demoted.id);
    const [history] = await sql`select details from people_audit where company_id=${restored} and action='recovery.restored'`;
    assert.deepEqual(history.details.snapshotMemberships, backup.manifest.tables.memberships);
    const owner = await getOwnerRoute(request('recovery/owner', restored, recoveryToken));
    assert.equal(owner.status, 200);
    assert.equal((await owner.json()).ownerEmail, null);
    const statusUpdate = await ticketRequest(updateTicketRoute, restored, recoveryToken, open.id, 'PATCH', { version: open.version, status: 'in_progress' });
    assert.equal(statusUpdate.status, 200);
    assert.equal((await statusUpdate.json()).ticket.status, 'in_progress');

    const requesterToken = await createSession(requesterId);
    for (const status of ['resolved', 'closed']) {
      const [ticket] = await sql`select id,version,status,assignee_id from tickets where company_id=${restored} and subject=${`Reopen ${status} ticket`}`;
      assert.equal(ticket.status, status);
      assert.equal(ticket.assignee_id, null);
      const [audit] = await sql`select details from ticket_audit where ticket_id=${ticket.id} and action='ticket.restore_assignment_cleared'`;
      assert.equal(audit.details.previousAssigneeId, demoted.id);
      const reopened = await ticketRequest(updateTicketRoute, restored, requesterToken, ticket.id, 'PATCH', { version: ticket.version, status: 'reopened' });
      assert.equal(reopened.status, 200);
      assert.equal((await reopened.json()).ticket.status, 'reopened');
    }

    assert.equal((await updatePerson(restored, recoveryToken, demoted.id, { role: 'requester', active: true })).status, 200);
    assert.equal((await getSession(demotedToken, restored)).membership.role, 'requester');
    assert.equal((await updatePerson(restored, demotedToken, demoted.id, { role: 'admin' })).status, 403);
  } finally {
    await sql`delete from companies where id=${restored}`;
  }
});

test('restored catalog manager approval persists when the service owner needs replacement', async (t) => {
  const { sql, companyId, userId, requesterId, addUser } = await fixture(t);
  process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-backup-signing-key-for-integration-tests';
  await sql`update memberships set role='admin' where company_id=${companyId} and user_id=${userId}`;
  const manager = await addUser('it_manager');
  const owner = await addUser('approver');
  const replacement = await addUser('approver');
  await sql`update memberships set manager_id=${manager.id} where company_id=${companyId} and user_id=${requesterId}`;
  const form = (await listCatalogForms(companyId)).find(({ itemType }) => itemType === 'laptop');
  await setCatalogOwner(companyId, 'admin', form.id, owner.id);
  await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', {
    model: 'Standard', startDate: '2030-01-15', reason: 'Replacement laptop',
  });
  const backup = await backupCompany(companyId, userId, 'admin');
  await sql`update memberships set active=false where company_id=${companyId} and user_id=${owner.id}`;
  const { company: restored } = await restoreCompany(backup, companyId, userId, 'admin');
  try {
    const [request] = await sql`select id,revision from catalog_requests where company_id=${restored}`;
    const approval = await decideCatalogApproval(restored, manager.id, 'it_manager', request.id, 'manager', 'approved', request.revision);
    assert.equal(approval.decision, 'approved');
    const pending = await getCatalogRequest(restored, userId, 'admin', request.id);
    assert.equal(pending.request.status, 'pending_approval');
    assert.equal(pending.request.revision, request.revision + 1);
    assert.equal(pending.approvals.find(({ stage }) => stage === 'manager').decisionBy, manager.id);
    const serviceOwner = pending.approvals.find(({ stage }) => stage === 'service_owner');
    assert.equal(serviceOwner.decision, 'pending');
    assert.equal(serviceOwner.approverId, owner.id);

    const noticePattern = `approval:${request.id}:service_owner:%`;
    const notices = await sql`select id from delivery_jobs where company_id=${restored} and event_key like ${noticePattern}`;
    assert.equal(notices.length, 0);
    await reassignCatalogApproval(restored, userId, 'admin', request.id, 'service_owner', replacement.id);
    const [notice] = await sql`select payload from delivery_jobs where company_id=${restored} and event_key like ${noticePattern}`;
    assert.equal(unseal(notice.payload).email, replacement.email);
    await decideCatalogApproval(restored, replacement.id, 'approver', request.id, 'service_owner', 'approved', request.revision + 2);
    assert.equal((await getCatalogRequest(restored, userId, 'admin', request.id)).request.status, 'approved');
  } finally {
    await sql`delete from companies where id=${restored}`;
  }
});
