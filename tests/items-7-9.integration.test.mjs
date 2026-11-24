import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixture } from './integration-support.mjs';
import { createArticle, publishArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { createChange, approveChange, updateChange } from '../lib/changes/service.ts';
import { queueMail } from '../lib/jobs/queue.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { addAttachment, createTicket } from '../lib/tickets/service.ts';
import { backupCompany, restoreCompany, saveAttachmentBytes } from '../lib/recovery/service.ts';
import { getDb } from '../db/client.ts';

test('items 7–9 emergency change, independent knowledge review, durable mail, and isolated restore', async (t) => {
  const f=await fixture(t);const {sql,companyId,userId,requesterId,addUser}=f;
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
  const submitted=await updateChange(companyId,userId,'admin',emergency.id,{status:'pending_approval'});
  await assert.rejects(()=>approveChange(companyId,reviewer.id,'technician',emergency.id,'approved',submitted.version),/Only managers/);
  await assert.rejects(()=>approveChange(companyId,managerApprover.id,'it_manager',emergency.id,'approved',submitted.version),/administrator approval/);
  await approveChange(companyId,adminApprover.id,'admin',emergency.id,'approved',submitted.version);
  await updateChange(companyId,userId,'admin',emergency.id,{status:'scheduled'});
  await updateChange(companyId,userId,'admin',emergency.id,{status:'implementing'});
  const completed=await updateChange(companyId,userId,'admin',emergency.id,{status:'completed',emergencyReviewed:true});
  assert.ok(completed.emergencyReviewedAt);
  const failedChange=await createChange(companyId,userId,'admin',{number:'CH-FAIL-1',title:'Failed rollout',description:'Rollback needed',type:'normal',risk:3,implementationPlan:'Deploy',testPlan:'Check',rollbackPlan:'Revert'});
  const failedSubmit=await updateChange(companyId,userId,'admin',failedChange.id,{status:'pending_approval'});
  await approveChange(companyId,managerApprover.id,'it_manager',failedChange.id,'approved',failedSubmit.version);
  await updateChange(companyId,userId,'admin',failedChange.id,{status:'scheduled'});
  await updateChange(companyId,userId,'admin',failedChange.id,{status:'implementing'});
  const failed=await updateChange(companyId,userId,'admin',failedChange.id,{status:'failed',outcome:'Validation failed; restored previous release'});
  assert.equal(failed.status,'failed');assert.match(failed.outcome,/restored previous release/);

  process.env.RELAY_QUEUE_SECRET='isolated-integration-test-queue-secret-32-characters';
  const old={key:process.env.RESEND_API_KEY,from:process.env.EMAIL_FROM,enabled:process.env.EMAIL_DISPATCH_ENABLED};
  try {
    process.env.RESEND_API_KEY='fake-key';process.env.EMAIL_FROM='relay@example.invalid';process.env.EMAIL_DISPATCH_ENABLED='1';
    await getDb().transaction(async(tx)=>queueMail(tx,companyId,'ticket_reply','jobs-once-test',{email:'safe@example.invalid',subject:'Test reply',text:'No private content'}));
    let delivered=0;const fake=async()=>{delivered++;return Response.json({id:'local-fake'});};
    await Promise.all([runJobs(fake,companyId),runJobs(fake,companyId)]);
    assert.equal(delivered,1);
    assert.equal((await sql`select count(*)::int as n from delivery_attempts a join delivery_jobs j on j.id=a.job_id where j.event_key='jobs-once-test' and a.status='sent'`)[0].n,1);
  } finally { for(const [key,value] of Object.entries({RESEND_API_KEY:old.key,EMAIL_FROM:old.from,EMAIL_DISPATCH_ENABLED:old.enabled}))if(value===undefined)delete process.env[key];else process.env[key]=value; }

  const ticket=await createTicket(companyId,requesterId,'requester',{type:'incident',subject:'Restore fixture',description:'Attachment bytes',impact:2,urgency:2});
  const attachment=await addAttachment(companyId,userId,'it_manager',ticket.id,{filename:'proof.txt',contentType:'text/plain',bytes:Buffer.from('bytes-ok'),visibility:'private'});
  await saveAttachmentBytes(attachment.id,Buffer.from('bytes-ok'));
  const backup=await backupCompany(companyId,userId,'admin');
  const restored=await restoreCompany(backup,userId,'admin');
  assert.equal(restored.attachmentsVerified,1);
  assert.equal(restored.attachmentChecksums[0].sha256,createHash('sha256').update('bytes-ok').digest('hex'));
  const [restoredCompany]=await sql`select count(*)::int as n from companies where id=${restored.company}`;
  assert.equal(restoredCompany.n,1);
  const [bytes]=await sql`select content from attachment_blobs where attachment_id=${restored.attachmentChecksums[0].attachmentId}`;
  assert.equal(Buffer.from(bytes.content,'base64').toString(),'bytes-ok');
  await sql`delete from companies where id=${restored.company}`;
});
