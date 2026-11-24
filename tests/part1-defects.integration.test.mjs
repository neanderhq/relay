import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { fixture } from './integration-support.mjs';
import { ConflictError, ForbiddenError } from '../lib/validation.ts';
import { addAttachment, addMessage, createTicket, getTicket, readAttachment, updateTicket } from '../lib/tickets/service.ts';
import { createHoliday, createPolicy, getTicketSla, listHolidays, listPolicies, listRoutingRules } from '../lib/sla/service.ts';
import { createCatalogRequest, decideCatalogApproval, cancelCatalogRequest } from '../lib/catalog/service.ts';
import { approveChange, createChange, listChanges, updateChange } from '../lib/changes/service.ts';
import { createAsset, listAssets, listServices, transferAsset } from '../lib/assets/service.ts';
import { companyAddress, inboundAuthStatus, ingestInbound, loopSuppressed, queueStaffEmail, resolveInboundCompany } from '../lib/mail/service.ts';
import { listProblems } from '../lib/problems/service.ts';
import { createArticle, listArticles } from '../lib/knowledge/service.ts';
import { updatePerson } from '../lib/people/service.ts';
import { acceptInvitation } from '../lib/auth/service.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { POST as inboundRoute } from '../app/api/mail/inbound/route.ts';
import { hashPassword, tokenDigest } from '../lib/auth/crypto.ts';

const plan = { risk: 2, implementationPlan: 'Install', testPlan: 'Verify', rollbackPlan: 'Restore' };
const exactlyOneWins = (results, loser) => {
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(results.map((r) => r.status === 'rejected' ? String(r.reason) : 'ok')));
  const [rejected] = results.filter((r) => r.status === 'rejected');
  if (typeof loser === 'function') assert.ok(rejected.reason instanceof loser, String(rejected.reason)); else assert.match(String(rejected.reason), loser);
};
const ticketInput = (subject) => ({ type: 'incident', subject, description: 'Details', impact: 3, urgency: 3 });
const allDay = Object.fromEntries(['0', '1', '2', '3', '4', '5', '6'].map((d) => [d, [{ start: '00:00', end: '23:59' }]]));
const backdate = (sql, ticketId, hours) => sql`update ticket_sla_snapshots set last_calculated_at = now() - make_interval(hours => ${hours}) where ticket_id = ${ticketId}`;
const snapshot = async (companyId, userId, ticketId) => (await getTicketSla(companyId, userId, 'it_manager', ticketId)).snapshot;

test('Part 1 review defects are fixed against PostgreSQL', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  const [{ email: requesterEmail }] = await sql`select email from users where id = ${requesterId}`;
  const [policy] = await createPolicy(companyId, 'it_manager', { name: 'Always on', timezone: 'UTC', workingHours: allDay, allowedPauseStatuses: ['pending'], targets: { p1: { firstResponseSeconds: 1_000_000, resolutionSeconds: 1_000_000 }, p2: { firstResponseSeconds: 600, resolutionSeconds: 3600 }, p3: { firstResponseSeconds: 600, resolutionSeconds: 3600 }, p4: { firstResponseSeconds: 600, resolutionSeconds: 3600 } } });

  await t.test('D1 inbound mail: token required, loop headers ignored, replies threaded and scoped', async () => {
    assert.equal(inboundAuthStatus('Bearer anything', ''), 503);
    assert.equal(inboundAuthStatus('Bearer anything', undefined), 503);
    assert.equal(inboundAuthStatus('Bearer wrong', 'ingest-test-token'), 401);
    assert.equal(inboundAuthStatus(null, 'ingest-test-token'), 401);
    assert.equal(inboundAuthStatus('Bearer ingest-test-token', 'ingest-test-token'), null);
    assert.equal(loopSuppressed({ 'Auto-Submitted': 'auto-replied' }, 'a@example.test'), true);
    assert.equal(loopSuppressed({ 'auto-submitted': 'No' }, 'a@example.test'), false);
    for (const precedence of ['bulk', 'junk', 'list']) assert.equal(loopSuppressed({ Precedence: precedence }, 'a@example.test'), true);

    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Mail thread'));
    const subject = `Re: Mail thread [ticket:${ticket.id}]`;
    const reply = await ingestInbound(companyId, { messageId: `<${randomUUID()}@mail>`, sender: `Requester <${requesterEmail.toUpperCase()}>`, subject, body: 'Still broken' });
    assert.equal(reply.ticketId, ticket.id);
    const messages = await sql`select * from ticket_messages where ticket_id = ${ticket.id}`;
    assert.equal(messages.length, 1);
    assert.equal(messages[0].visibility, 'public');
    assert.equal(messages[0].author_user_id, requesterId);
    assert.equal((await ingestInbound(companyId, { messageId: reply.message.messageId, sender: requesterEmail, subject, body: 'Still broken' })).duplicate, true);
    assert.equal((await sql`select count(*)::int as n from ticket_messages where ticket_id = ${ticket.id}`)[0].n, 1);

    const auto = await ingestInbound(companyId, { messageId: `<${randomUUID()}@mail>`, sender: requesterEmail, subject, body: 'Out of office', headers: { 'Auto-Submitted': 'auto-replied' } });
    assert.equal(auto.suppressed, true);
    const outsider = await addUser('requester');
    const outsiderId = `<${randomUUID()}@mail>`;
    await assert.rejects(() => ingestInbound(companyId, { messageId: outsiderId, sender: outsider.email, subject, body: 'Not mine' }), /may not reply/);
    assert.equal((await sql`select count(*)::int as n from mailbox_messages where message_id = ${outsiderId}`)[0].n, 0);
    await assert.rejects(() => ingestInbound(otherCompanyId, { messageId: `<${randomUUID()}@mail>`, sender: requesterEmail, subject, body: 'Wrong tenant' }), /Ticket not found/);

    const staffReply = await ingestInbound(companyId, { messageId: `<${randomUUID()}@mail>`, sender: (await sql`select email from users where id = ${userId}`)[0].email, subject, body: 'Looking now' });
    assert.ok(staffReply.ticketMessageId);
    assert.ok((await snapshot(companyId, userId, ticket.id)).firstResponseAt);
    assert.equal((await sql`select count(*)::int as n from ticket_messages where ticket_id = ${ticket.id}`)[0].n, 2);
  });

  await t.test('D2 catalog approvals: locked, pending-only, revision-checked, separate deciders, one winner', async () => {
    const admin = await addUser('admin');
    const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', { model: 'Standard', startDate: '2026-12-01', reason: 'Starter' });
    const [manager] = await sql`select approver_id from catalog_approvals where request_id = ${request.id} and stage = 'manager'`;
    await assert.rejects(() => decideCatalogApproval(otherCompanyId, admin.id, 'admin', request.id, 'manager', 'approved', request.revision), /not found|not active/);
    await assert.rejects(() => decideCatalogApproval(companyId, admin.id, 'admin', request.id, 'manager', 'approved', request.revision - 1), ConflictError);
    const race = await Promise.allSettled([
      decideCatalogApproval(companyId, manager.approver_id, 'it_manager', request.id, 'manager', 'approved', request.revision),
      decideCatalogApproval(companyId, admin.id, 'admin', request.id, 'manager', 'approved', request.revision),
    ]);
    exactlyOneWins(race, ConflictError);
    const winner = race.find((r) => r.status === 'fulfilled').value.decisionBy;
    const [current] = await sql`select revision, status from catalog_requests where id = ${request.id}`;
    assert.equal(current.revision, request.revision + 1);
    await assert.rejects(() => decideCatalogApproval(companyId, winner, winner === admin.id ? 'admin' : 'it_manager', request.id, 'service_owner', 'approved', current.revision), /both approval stages|not assigned/);
    const solo = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', { model: 'Standard', startDate: '2026-12-02', reason: 'Second' });
    const afterManager = await decideCatalogApproval(companyId, admin.id, 'admin', solo.id, 'manager', 'approved', solo.revision);
    assert.equal(afterManager.decisionBy, admin.id);
    const [soloNow] = await sql`select revision from catalog_requests where id = ${solo.id}`;
    await assert.rejects(() => decideCatalogApproval(companyId, admin.id, 'admin', solo.id, 'service_owner', 'approved', soloNow.revision), /both approval stages/);
    assert.equal((await sql`select decision from catalog_approvals where request_id = ${solo.id} and stage = 'service_owner'`)[0].decision, 'pending');

    const cancelled = await createCatalogRequest(companyId, requesterId, 'requester', 'software', { software: 'Editor', licenseType: 'Named', reason: 'Work' });
    const after = await cancelCatalogRequest(companyId, requesterId, 'requester', cancelled.id, 'No longer needed');
    await assert.rejects(() => decideCatalogApproval(companyId, admin.id, 'admin', cancelled.id, 'manager', 'approved', after.revision), /not awaiting approval/);
  });

  await t.test('D3 SLA accrues under the previous status with holidays and breaches never clear', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('SLA clock'));
    await backdate(sql, ticket.id, 2);
    let current = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'pending' });
    let snap = await snapshot(companyId, userId, ticket.id);
    assert.ok(snap.resolutionElapsedSeconds >= 7080 && snap.resolutionElapsedSeconds <= 7260, String(snap.resolutionElapsedSeconds));
    assert.equal(snap.firstResponseElapsedSeconds, snap.resolutionElapsedSeconds);
    assert.equal(snap.resolutionBreached, true);
    assert.equal(snap.responseBreached, true);
    const openTime = snap.resolutionElapsedSeconds;

    await backdate(sql, ticket.id, 2);
    current = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, status: 'in_progress' });
    snap = await snapshot(companyId, userId, ticket.id);
    assert.ok(snap.resolutionElapsedSeconds - openTime < 5, 'pending time must not count');
    assert.ok(snap.accumulatedPausedSeconds >= 7080, String(snap.accumulatedPausedSeconds));

    current = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, impact: 1, urgency: 1 });
    snap = await snapshot(companyId, userId, ticket.id);
    assert.equal(snap.priority, 'p1');
    assert.equal(snap.resolutionTargetSeconds, 1_000_000);
    assert.equal(snap.resolutionBreached, true);
    assert.equal(snap.responseBreached, true);

    current = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, status: 'resolved', resolution: 'Verified repair' });
    const resolvedTime = (await snapshot(companyId, userId, ticket.id)).resolutionElapsedSeconds;
    await backdate(sql, ticket.id, 2);
    await updateTicket(companyId, requesterId, 'requester', ticket.id, { version: current.version, status: 'reopened' });
    snap = await snapshot(companyId, userId, ticket.id);
    assert.ok(snap.resolutionElapsedSeconds - resolvedTime < 5, 'resolved time must not count');
    assert.equal(snap.reopenCount, 1);
    assert.equal(snap.resolutionBreached, true);
    assert.equal(snap.responseBreached, true);

    const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    await createHoliday(companyId, 'it_manager', { policyId: policy.id, holidayDate: day(0), name: 'Today' });
    await createHoliday(companyId, 'it_manager', { policyId: policy.id, holidayDate: day(1), name: 'Yesterday' });
    await assert.rejects(() => createHoliday(otherCompanyId, 'it_manager', { policyId: policy.id, holidayDate: day(2), name: 'Foreign' }), /policy not found/);
    const holidayTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Holiday clock'));
    await backdate(sql, holidayTicket.id, 2);
    await updateTicket(companyId, userId, 'it_manager', holidayTicket.id, { version: holidayTicket.version, status: 'in_progress' });
    snap = await snapshot(companyId, userId, holidayTicket.id);
    assert.equal(snap.resolutionElapsedSeconds, 0);
    assert.equal(snap.resolutionBreached, false);
    await sql`delete from sla_holidays where policy_id = ${policy.id}`;
  });

  await t.test('D1 mail round trip routes by address, queues public replies only, threads and deduplicates', async () => {
    process.env.MAIL_INGEST_TOKEN = 'mail-ingest-test-token';
    process.env.MAIL_INBOUND_ADDRESS = 'relay@example.invalid';
    await assert.rejects(() => resolveInboundCompany(companyAddress('unknown-mail-company')), /Unknown inbound company address/);
    const [{ slug }] = await sql`select slug from companies where id=${companyId}`;
    const to = companyAddress(slug);
    const [{ email: roundtripEmail }] = await sql`update users set email='roundtrip@example.invalid' where id=${requesterId} returning email`;
    assert.equal(await resolveInboundCompany(to), companyId);
    const incomingId = `<${randomUUID()}@mail>`;
    const inboundResponse = await inboundRoute(new Request('http://localhost/api/mail/inbound', { method: 'POST', headers: { authorization: 'Bearer mail-ingest-test-token', 'content-type': 'application/json' }, body: JSON.stringify({ to, messageId: incomingId, from: roundtripEmail, subject: 'Round trip request', text: 'Please help', inReplyTo: '', references: '' }) }));
    assert.equal(inboundResponse.status, 200);
    const inbound = await inboundResponse.json();
    const ticketId = inbound.ticketId;
    assert.ok(ticketId);
    const before = (await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and kind='ticket_reply'`)[0].n;
    const privateNote = await addMessage(companyId, userId, 'it_manager', ticketId, 'Internal only', 'private', 'roundtrip-private');
    assert.equal(privateNote.visibility, 'private');
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and kind='ticket_reply'`)[0].n, before);
    const publicReply = await addMessage(companyId, userId, 'it_manager', ticketId, 'We are investigating', 'public', 'roundtrip-public');
    const publicReplay = await addMessage(companyId, userId, 'it_manager', ticketId, 'We are investigating', 'public', 'roundtrip-public');
    assert.equal(publicReplay.id, publicReply.id);
    const replyJobs = await sql`select event_key,payload from delivery_jobs where company_id=${companyId} and event_key=${`reply:${publicReply.id}`}`;
    assert.equal(replyJobs.length, 1);
    const queuedPayload = unseal(replyJobs[0].payload);
    assert.equal(queuedPayload.email, roundtripEmail);
    assert.equal(queuedPayload.text, 'We are investigating');
    const old = { key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM, enabled: process.env.EMAIL_DISPATCH_ENABLED };
    let requestBody;
    try {
      process.env.RESEND_API_KEY='fake-key'; process.env.EMAIL_FROM='relay@example.invalid'; process.env.EMAIL_DISPATCH_ENABLED='1';
      await runJobs(async (_url, init) => { requestBody=JSON.parse(init.body); return Response.json({id:'fake-message-id'}); }, companyId);
    } finally { for (const [key,value] of Object.entries({RESEND_API_KEY:old.key,EMAIL_FROM:old.from,EMAIL_DISPATCH_ENABLED:old.enabled})) if(value===undefined) delete process.env[key]; else process.env[key]=value; }
    const outboundId = requestBody.headers['Message-ID'];
    assert.equal(outboundId, queuedPayload.messageId);
    assert.deepEqual(requestBody.reply_to, [to]);
    assert.match(outboundId, /@example\.invalid>$/);
    const requesterReply = await ingestInbound(companyId, { messageId: `<${randomUUID()}@mail>`, sender: roundtripEmail, subject: 'Re: Round trip request', body: 'More details', inReplyTo: outboundId, references: outboundId });
    assert.equal(requesterReply.ticketId, ticketId);
    assert.equal((await ingestInbound(companyId, { messageId: requesterReply.message.messageId, sender: roundtripEmail, subject: 'Re: Round trip request', body: 'More details', inReplyTo: outboundId })).duplicate, true);
    assert.equal((await sql`select count(*)::int as n from ticket_messages where ticket_id=${ticketId} and body='More details'`)[0].n, 1);
    await sql`update users set email=${requesterEmail} where id=${requesterId}`;
  });

  await t.test('D4 changes: independent approver, pending-only, versioned reject/resubmit, material edits reapprove', async () => {
    const owner = await addUser('it_manager');
    const approver = await addUser('it_manager');
    const second = await addUser('admin');
    const change = await createChange(companyId, userId, 'it_manager', { number: `CH-${randomUUID()}`, title: 'Patch', description: 'Patch servers', type: 'normal', ownerId: owner.id, ...plan });
    await assert.rejects(() => approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', change.version), /not awaiting approval/);
    let current = await updateChange(companyId, userId, 'it_manager', change.id, { version: change.version, status: 'pending_approval' });
    assert.equal(current.version, change.version + 1);
    await assert.rejects(() => approveChange(companyId, userId, 'it_manager', change.id, 'approved', current.version), ForbiddenError);
    await assert.rejects(() => approveChange(companyId, owner.id, 'it_manager', change.id, 'approved', current.version), ForbiddenError);
    await assert.rejects(() => approveChange(otherCompanyId, approver.id, 'it_manager', change.id, 'approved', current.version), /Change not found/);
    await approveChange(companyId, approver.id, 'it_manager', change.id, 'rejected', current.version);
    const [rejected] = await sql`select status, version from changes where id = ${change.id}`;
    assert.deepEqual([rejected.status, rejected.version], ['draft', current.version + 1]);
    await assert.rejects(() => approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', rejected.version), /not awaiting approval/);
    current = await updateChange(companyId, userId, 'it_manager', change.id, { version: rejected.version, status: 'pending_approval' });
    assert.equal(current.version, rejected.version + 1);
    const race = await Promise.allSettled([
      approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', current.version),
      approveChange(companyId, second.id, 'admin', change.id, 'approved', current.version),
    ]);
    exactlyOneWins(race, ConflictError);
    current = await updateChange(companyId, userId, 'it_manager', change.id, { version: current.version, status: 'scheduled' });
    current = await updateChange(companyId, userId, 'it_manager', change.id, { version: current.version, rollbackPlan: 'Restore snapshot' });
    assert.equal(current.status, 'pending_approval');
    const states = await sql`select state from change_approvals where change_id = ${change.id} and state in ('approved', 'pending')`;
    assert.equal(states.length, 0);
    await approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', current.version);
    for (const status of ['scheduled', 'implementing', 'completed']) current = await updateChange(companyId, userId, 'it_manager', change.id, { version: current.version, status });
    await assert.rejects(() => updateChange(companyId, userId, 'it_manager', change.id, { version: current.version, testPlan: 'Rewrite history' }), /Closed changes/);
  });

  await t.test('D5 asset custody requires the expected custodian, valid status and a single winner', async () => {
    const [asset] = await createAsset(companyId, 'it_manager', { assetTag: `A-${randomUUID().slice(0, 8)}`, type: 'equipment', name: 'Laptop' });
    const a = await addUser('requester');
    const b = await addUser('requester');
    await assert.rejects(() => transferAsset(companyId, userId, 'it_manager', asset.id, a.id), /Expected custodian is required/);
    await assert.rejects(() => transferAsset(otherCompanyId, userId, 'it_manager', asset.id, a.id, null), /Asset not found/);
    const foreign = await addUser('requester', otherCompanyId);
    await assert.rejects(() => transferAsset(companyId, userId, 'it_manager', asset.id, foreign.id, null), /not active/);
    const race = await Promise.allSettled([
      transferAsset(companyId, userId, 'it_manager', asset.id, a.id, null),
      transferAsset(companyId, userId, 'it_manager', asset.id, b.id, null),
    ]);
    exactlyOneWins(race, ConflictError);
    assert.equal((await sql`select count(*)::int as n from asset_history where asset_id = ${asset.id}`)[0].n, 1);
    const [repair] = await createAsset(companyId, 'it_manager', { assetTag: `R-${randomUUID().slice(0, 8)}`, type: 'equipment', name: 'Broken', status: 'in_repair' });
    await assert.rejects(() => transferAsset(companyId, userId, 'it_manager', repair.id, a.id, null), /in_repair cannot be assigned/);
    await assert.rejects(() => transferAsset(companyId, userId, 'it_manager', repair.id, null, null), /Only assigned assets/);
  });

  await t.test('D6 attachments store hashed bytes under server keys and inherit private visibility', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Attachment'));
    const note = await addMessage(companyId, userId, 'it_manager', ticket.id, 'Internal logs', 'private');
    const bytes = new TextEncoder().encode('secret log line\n');
    const privateFile = await addAttachment(companyId, userId, 'it_manager', ticket.id, { filename: '../../etc/passwd', contentType: 'text/plain', bytes, visibility: 'public', messageId: note.id });
    assert.equal(privateFile.visibility, 'private');
    assert.match(privateFile.storageKey, new RegExp(`^tickets/${ticket.id}/[0-9a-f-]{36}$`));
    assert.equal(privateFile.filename.includes('/'), false);
    const [blob] = await sql`select sha256 from attachment_blobs where attachment_id = ${privateFile.id}`;
    assert.equal(blob.sha256, createHash('sha256').update(bytes).digest('hex'));
    const read = await readAttachment(companyId, userId, 'it_manager', ticket.id, privateFile.id);
    assert.deepEqual(new Uint8Array(read.content), bytes);
    await assert.rejects(() => readAttachment(companyId, requesterId, 'requester', ticket.id, privateFile.id), /Attachment not found/);
    assert.equal((await getTicket(companyId, requesterId, 'requester', ticket.id)).attachments.length, 0);
    await assert.rejects(() => addAttachment(companyId, requesterId, 'requester', ticket.id, { filename: 'x.txt', contentType: 'text/plain', bytes, visibility: 'public', messageId: note.id }), /Message not found/);
    await assert.rejects(() => addAttachment(companyId, requesterId, 'requester', ticket.id, { filename: 'x.txt', contentType: 'text/plain', bytes, visibility: 'private' }), /Only staff/);
    await assert.rejects(() => addAttachment(companyId, requesterId, 'requester', ticket.id, { filename: 'empty.txt', contentType: 'text/plain', bytes: new Uint8Array(), visibility: 'public' }), /between 1 byte/);
    const shared = await addAttachment(companyId, requesterId, 'requester', ticket.id, { filename: 'screenshot.png', contentType: 'image/png', bytes, visibility: 'public' });
    assert.equal((await readAttachment(companyId, requesterId, 'requester', ticket.id, shared.id)).sha256, blob.sha256);
    const stranger = await addUser('requester');
    await assert.rejects(() => readAttachment(companyId, stranger.id, 'requester', ticket.id, shared.id), /Ticket not found/);
    await assert.rejects(() => readAttachment(otherCompanyId, userId, 'it_manager', ticket.id, shared.id), /Ticket not found/);
    await sql`update attachment_blobs set content = ${Buffer.from('tampered').toString('base64')} where attachment_id = ${shared.id}`;
    await assert.rejects(() => readAttachment(companyId, userId, 'it_manager', ticket.id, shared.id), /integrity/);
  });

  await t.test('D7 outbound email is staff-only with recipients from Relay records', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Email'));
    await assert.rejects(() => queueStaffEmail(companyId, requesterId, 'requester', { ticketId: ticket.id, subject: 'Hi', body: 'Body', idempotencyKey: 'r1' }), /Only IT staff/);
    const email = await queueStaffEmail(companyId, userId, 'it_manager', { ticketId: ticket.id, subject: 'Update', body: 'We fixed it', idempotencyKey: `e-${ticket.id}` });
    assert.equal(email.toAddress, requesterEmail);
    assert.equal(email.ticketId, ticket.id);
    await assert.rejects(() => queueStaffEmail(otherCompanyId, userId, 'it_manager', { ticketId: ticket.id, subject: 'x', body: 'x', idempotencyKey: 'x1' }), /Ticket not found/);
    const foreign = await addUser('requester', otherCompanyId);
    await assert.rejects(() => queueStaffEmail(companyId, userId, 'it_manager', { userId: foreign.id, subject: 'x', body: 'x', idempotencyKey: 'x2' }), /not an active company member/);
  });

  await t.test('D8 requester reads are limited to their own records and published knowledge', async () => {
    const custodian = await addUser('requester');
    const [mine] = await createAsset(companyId, 'it_manager', { assetTag: `M-${randomUUID().slice(0, 8)}`, type: 'equipment', name: 'Mine', custodianId: custodian.id, status: 'assigned' });
    const visibleAssets = await listAssets(companyId, custodian.id, 'requester');
    assert.deepEqual(visibleAssets.map((a) => a.id), [mine.id]);
    assert.ok((await listAssets(companyId, userId, 'it_manager')).length > 1);
    await assert.rejects(() => listServices(companyId, 'requester'), ForbiddenError);
    assert.equal((await listChanges(companyId, requesterId, 'requester')).length, 0);
    assert.ok((await listChanges(companyId, userId, 'it_manager')).length > 0);
    await assert.rejects(() => listProblems(companyId, 'requester'), ForbiddenError);
    await assert.rejects(() => listPolicies(companyId, 'requester'), ForbiddenError);
    await assert.rejects(() => listHolidays(companyId, 'requester', policy.id), ForbiddenError);
    await assert.rejects(() => listRoutingRules(companyId, 'approver'), ForbiddenError);
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('My SLA'));
    assert.ok(await getTicketSla(companyId, requesterId, 'requester', ticket.id));
    await assert.rejects(() => getTicketSla(companyId, custodian.id, 'requester', ticket.id), /Ticket not found/);
    await assert.rejects(() => getTicketSla(otherCompanyId, userId, 'it_manager', ticket.id), /Ticket not found/);
    await createArticle(companyId, userId, 'it_manager', { title: 'Draft runbook', body: 'Secret', visibility: 'employee', status: 'draft' });
    assert.equal((await listArticles(companyId, 'requester', 'draft')).some((a) => a.status !== 'published'), false);
    assert.equal((await listArticles(companyId, 'it_manager', 'draft')).length, 1);
  });

  await t.test('D9 people: current role guarded, last admin locked, invitations keep passwords', async () => {
    const boss = await addUser('admin', otherCompanyId);
    const deputy = await addUser('admin', otherCompanyId);
    const manager = await addUser('it_manager', otherCompanyId);
    await assert.rejects(() => updatePerson(otherCompanyId, manager.id, 'it_manager', boss.id, { name: 'Renamed' }), /Role is not permitted/);
    await assert.rejects(() => updatePerson(otherCompanyId, manager.id, 'it_manager', boss.id, { role: 'technician' }), /Role is not permitted/);
    await assert.rejects(() => updatePerson(companyId, boss.id, 'admin', deputy.id, { role: 'technician' }), /Person not found/);
    const race = await Promise.allSettled([
      updatePerson(otherCompanyId, boss.id, 'admin', deputy.id, { role: 'it_manager' }),
      updatePerson(otherCompanyId, deputy.id, 'admin', boss.id, { role: 'it_manager' }),
    ]);
    exactlyOneWins(race, /retain an active admin/);
    assert.equal((await sql`select count(*)::int as n from memberships where company_id = ${otherCompanyId} and role = 'admin' and active`)[0].n, 1);

    const passwordHash = await hashPassword('original correct horse battery');
    const invitee = await addUser('requester', companyId, 'Original Name');
    await sql`update users set password_hash = ${passwordHash} where id = ${invitee.id}`;
    const token = randomUUID();
    await sql`insert into invitations (company_id, email, role, token_hash, expires_at, invited_by) values (${otherCompanyId}, ${invitee.email}, 'requester', ${tokenDigest(token)}, now() + interval '1 day', ${boss.id})`;
    await assert.rejects(() => acceptInvitation(token, 'Hijacker', 'attacker chosen password 123'), /existing Relay password/);
    const accepted = await acceptInvitation(token, 'Hijacker', 'original correct horse battery');
    assert.equal(accepted.companyId, otherCompanyId);
    const [stored] = await sql`select name, password_hash from users where id = ${invitee.id}`;
    assert.deepEqual([stored.name, stored.password_hash], ['Original Name', passwordHash]);
    assert.equal((await sql`select count(*)::int as n from memberships where company_id = ${otherCompanyId} and user_id = ${invitee.id}`)[0].n, 1);
    assert.equal(await acceptInvitation(token, 'Again', 'original correct horse battery'), null);
  });

  await t.test('D10 company/updated indexes are not unique', async () => {
    const rows = await sql`select indexname, indexdef from pg_indexes where indexname in ('tickets_company_updated_idx', 'catalog_requests_company_updated_idx')`;
    assert.equal(rows.length, 2);
    for (const row of rows) assert.doesNotMatch(row.indexdef, /UNIQUE/);
    const [a, b] = await Promise.all([createTicket(companyId, requesterId, 'requester', ticketInput('Same instant A')), createTicket(companyId, requesterId, 'requester', ticketInput('Same instant B'))]);
    await sql`update tickets set updated_at = '2026-01-01T00:00:00Z' where id in (${a.id}, ${b.id})`;
    assert.equal((await sql`select count(*)::int as n from tickets where updated_at = '2026-01-01T00:00:00Z' and company_id = ${companyId}`)[0].n, 2);
  });

  await t.test('D12 tickets: versioned updates, explicit transitions, staff-only routing, no self major incident', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Versioned'));
    await assert.rejects(() => updateTicket(otherCompanyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'in_progress' }), /Ticket not found/);
    const race = await Promise.allSettled([
      updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'in_progress' }),
      updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'pending' }),
    ]);
    exactlyOneWins(race, ConflictError);
    let current = race.find((r) => r.status === 'fulfilled').value;
    assert.equal(current.version, ticket.version + 1);
    await assert.rejects(() => updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'resolved', resolution: 'Verified repair' }), ConflictError);
    await assert.rejects(() => updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, status: 'reopened' }), /Cannot change ticket status/);
    await assert.rejects(() => updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, majorIncidentId: ticket.id }), /own major incident/);
    await assert.rejects(() => updateTicket(companyId, requesterId, 'requester', ticket.id, { version: current.version, status: 'resolved', resolution: 'Verified repair' }), /Only staff/);
    current = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, status: 'closed', resolution: 'Verified repair' });
    await assert.rejects(() => updateTicket(companyId, userId, 'it_manager', ticket.id, { version: current.version, status: 'in_progress' }), /Cannot change ticket status from closed/);
    assert.equal((await updateTicket(companyId, requesterId, 'requester', ticket.id, { version: current.version, status: 'reopened' })).status, 'reopened');

    const [group] = await sql`insert into groups (company_id, name) values (${companyId}, ${`Desk ${randomUUID()}`}) returning id`;
    const requesterInGroup = await addUser('requester');
    const inactiveTech = await addUser('technician');
    const activeTech = await addUser('technician');
    await sql`update memberships set group_id = ${group.id} where company_id = ${companyId} and user_id in (${requesterInGroup.id}, ${inactiveTech.id}, ${activeTech.id})`;
    await sql`update memberships set active = false where company_id = ${companyId} and user_id = ${inactiveTech.id}`;
    await sql`insert into routing_rules (company_id, name, priority, target_assignee_id, sort_order) values (${companyId}, 'To requester', 'p2', ${requesterInGroup.id}, 0)`;
    await sql`insert into routing_rules (company_id, name, priority, target_group_id, sort_order) values (${companyId}, 'To desk', 'p4', ${group.id}, 1)`;
    try {
      assert.equal((await createTicket(companyId, requesterId, 'requester', { ...ticketInput('Routed p2'), impact: 2, urgency: 2 })).assigneeId, null);
      assert.equal((await createTicket(companyId, requesterId, 'requester', { ...ticketInput('Routed p4'), impact: 4, urgency: 4 })).assigneeId, activeTech.id);
    } finally { await sql`delete from routing_rules where company_id = ${companyId}`; }
  });
});
