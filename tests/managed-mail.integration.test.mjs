import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { after, test } from 'node:test';
import { PATCH as patchChangeRoute } from '../app/api/changes/[changeId]/route.ts';
import { POST as createCatalogRoute } from '../app/api/catalog/route.ts';
import { POST as catalogApprovalRoute } from '../app/api/catalog/[requestId]/approvals/route.ts';
import { getDb, getSql } from '../db/client.ts';
import { createSession } from '../lib/auth/service.ts';
import { createChange } from '../lib/changes/service.ts';
import { queueMail, seal, unseal } from '../lib/jobs/queue.ts';
import { retryJob, runJobs } from '../lib/jobs/worker.ts';
import { pollManagedInbox } from '../lib/mail/inbox.ts';
import { ticketReplyAddress } from '../lib/mail/managed.ts';
import { queueStaffEmail } from '../lib/mail/service.ts';
import { updatePerson } from '../lib/people/service.ts';
import { addMessage, createTicket } from '../lib/tickets/service.ts';
import { fixture } from './integration-support.mjs';
import { assertSigned, incoming, inboxFixture, setManagedMailEnv } from './managed-mail-fixture.mjs';

test('managed mail retries one immutable request after lost acknowledgement and reconciles receipts', async (t) => {
  const { sql, companyId } = await fixture(t);
  setManagedMailEnv(t);
  const job = async label => (await getDb().transaction(tx => queueMail(tx, companyId, 'ticket_reply', label, {
    email: 'member@example.invalid', subject: label, text: 'Original body',
  })))[0];
  const delayed = await job('Lost acknowledgement');
  const rejected = await job('Rejected');
  const expired = await job('Expired');
  const unknown = await job('Uncertain');
  const submissions = new Map();
  const send = async (url, init) => {
    const key = assertSigned(init).get('idempotency-key');
    assert.equal(new URL(url).pathname, '/v1/send');
    assert.equal(init.method, 'POST');
    assert.ok(!submissions.has(key));
    submissions.set(key, init.body);
    if (key === delayed.id) throw new Error('Response lost after saving the managed job');
    if (key === rejected.id) return Response.json({ status: 'rejected', error_code: 'MessageRejected' });
    if (key === unknown.id) return Response.json({ status: 'uncertain', retry_at: 1796200000 });
    assert.equal(key, expired.id);
    return Response.json({ status: 'expired' });
  };
  await Promise.all([runJobs(send, companyId), runJobs(send, companyId)]);
  assert.equal(submissions.size, 4);
  const states = async () => Object.fromEntries((await sql`select id,status from delivery_jobs where company_id=${companyId}`)
    .map(row => [row.id, row.status]));
  assert.deepEqual(await states(), { [delayed.id]: 'retry', [rejected.id]: 'rejected', [expired.id]: 'expired', [unknown.id]: 'uncertain' });
  for (const id of [rejected.id, expired.id, unknown.id]) await assert.rejects(retryJob(companyId, id));

  const [persisted] = await sql`select managed_request from delivery_jobs where id=${delayed.id}`;
  assert.equal(unseal(persisted.managed_request), submissions.get(delayed.id));
  assert.ok(!persisted.managed_request.includes('Original body'));
  await sql`update delivery_jobs set status='processing', managed_claim=${randomUUID()}, next_at=now()-interval '1 second',
    payload=${seal({ email: 'different@example.invalid', subject: 'Changed source', text: 'Changed body' })}
    where id=${delayed.id}`;
  const checkHash = createHash('sha256').update(submissions.get(delayed.id)).digest('hex');
  const restartedProcess = `
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { runJobs } from './lib/jobs/worker.ts';
    import { getSql } from './db/client.ts';
    const { JOB_ID, COMPANY_ID, EXPECTED_BODY_HASH } = process.env;
    try {
      const outcome = await runJobs(async (url, init) => {
        assert.equal(new URL(url).pathname, '/v1/send');
        assert.equal(init.method, 'POST');
        assert.equal(new Headers(init.headers).get('idempotency-key'), JOB_ID);
        assert.equal(createHash('sha256').update(init.body).digest('hex'), EXPECTED_BODY_HASH);
        return Response.json({ status: 'queued' });
      }, COMPANY_ID);
      assert.deepEqual(outcome, { processed: 1, accepted: 0 });
    } finally { await getSql().end(); }
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', restartedProcess], {
    env: { ...process.env, JOB_ID: delayed.id, COMPANY_ID: companyId, EXPECTED_BODY_HASH: checkHash },
  });
  assert.equal((await states())[delayed.id], 'queued');

  await sql`update delivery_jobs set next_at=now() where id in ${sql([delayed.id, unknown.id])}`;
  const reads = new Set();
  const lookup = async (url, init) => {
    const id = new URL(url).pathname.split('/').at(-1);
    assertSigned(init);
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    reads.add(id);
    if (id === unknown.id) return Response.json({ error: 'Unknown send attempt' }, { status: 404 });
    return Response.json({ status: 'accepted', provider_message_id: 'ses-accepted-fixture' });
  };
  await runJobs(lookup, companyId);
  assert.deepEqual(reads, new Set([delayed.id, unknown.id]));
  const [accepted] = await sql`select status, provider_id from delivery_jobs where id=${delayed.id}`;
  assert.deepEqual({ ...accepted }, { status: 'accepted', provider_id: 'ses-accepted-fixture' });
  assert.equal((await states())[unknown.id], 'uncertain', 'missing receipt does not authorize a new send');
});

test('staff mail requires current company membership for submission and preserves receipt lookups', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const shared = await addUser('requester');
  const [{ email: sharedEmail }] = await sql`update users set email=${`${shared.id}@example.invalid`} where id=${shared.id} returning email`;
  const [{ email: eligibleEmail }] = await sql`update users set email=${`${requesterId}@example.invalid`} where id=${requesterId} returning email`;
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${shared.id}, 'requester')`;
  const staffMail = (recipientId, idempotencyKey) => queueStaffEmail(companyId, userId, 'it_manager', {
    userId: recipientId, idempotencyKey, subject: 'Staff update', body: 'Fictional message',
  });
  const acknowledged = await staffMail(shared.id, 'acknowledged-staff-mail');
  const interrupted = await staffMail(shared.id, 'interrupted-staff-mail');
  const initialSubmissions = new Set();
  await runJobs(async (_url, init) => {
    const key = assertSigned(init).get('idempotency-key');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body).to, [sharedEmail]);
    initialSubmissions.add(key);
    if (key === interrupted.id) throw new Error('Fixture lost the provider acknowledgement');
    return Response.json({ status: 'queued' });
  }, companyId);
  assert.deepEqual(initialSubmissions, new Set([acknowledged.id, interrupted.id]));

  const revoked = await staffMail(shared.id, 'unsent-staff-mail');
  const eligible = await staffMail(requesterId, 'eligible-staff-mail');
  const ticket = await createTicket(companyId, requesterId, 'requester', {
    type: 'incident', subject: 'Legacy mail ticket', description: 'Fictional issue', impact: 3, urgency: 3,
  });
  const legacyInput = {
    userId: requesterId, ticketId: ticket.id, subject: 'Legacy staff update', body: 'Fictional message',
    idempotencyKey: 'legacy-staff-mail',
  };
  const legacyJob = async (key, toAddress) => (await getDb().transaction(tx => queueMail(tx, companyId, 'ticket_reply', key, {
    toAddress, ticketId: legacyInput.ticketId, subject: legacyInput.subject, body: legacyInput.body,
  })))[0];
  const legacy = await legacyJob(legacyInput.idempotencyKey, eligibleEmail);
  const revokedLegacy = await legacyJob('revoked-legacy-staff-mail', sharedEmail);
  const submittedLegacy = await legacyJob('submitted-legacy-staff-mail', eligibleEmail);
  const reauthorize = (overrides = {}) => queueStaffEmail(companyId, userId, 'it_manager', {
    ...legacyInput, reauthorizeLegacy: true, ...overrides,
  });
  // The provider may have received the request before the worker recorded an attempt.
  await sql`update delivery_jobs set managed_request=${seal('{}')} where id=${submittedLegacy.id}`;
  await assert.rejects(reauthorize({ idempotencyKey: 'submitted-legacy-staff-mail' }), /matching unsent legacy staff message/);
  assert.equal((await reauthorize({ userId: shared.id, idempotencyKey: 'revoked-legacy-staff-mail' })).id, revokedLegacy.id);
  await updatePerson(companyId, userId, 'it_manager', shared.id, { active: false });
  await assert.rejects(reauthorize({ userId: shared.id, idempotencyKey: 'revoked-legacy-staff-mail' }), /active company member/);
  const [account] = await sql`select active from users where id=${shared.id}`;
  assert.equal(account.active, true);
  await sql`update delivery_jobs set next_at=now() where id in ${sql([acknowledged.id, interrupted.id])}`;

  const submissions = [];
  const receipts = [];
  const provider = async (url, init) => {
    const headers = assertSigned(init);
    if (init.method === 'POST') {
      const key = headers.get('idempotency-key');
      const message = JSON.parse(init.body);
      submissions.push(key);
      assert.deepEqual(message.to, [eligibleEmail]);
      if (key === legacy.id) {
        assert.equal(message.subject, legacyInput.subject);
        assert.ok(message.text.includes(legacyInput.body));
      }
    } else {
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      const id = new URL(url).pathname.split('/').at(-1);
      if (id === interrupted.id && !receipts.includes(id)) {
        receipts.push(id);
        return new Response(null, { status: 404 });
      }
      receipts.push(id);
    }
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-staff-receipt' });
  };
  await runJobs(provider, companyId);
  const statuses = async () => Object.fromEntries((await sql`select id, status from delivery_jobs where company_id=${companyId}`)
    .map(({ id, status }) => [id, status]));
  assert.deepEqual(await statuses(), {
    [acknowledged.id]: 'accepted', [interrupted.id]: 'uncertain', [revoked.id]: 'held',
    [eligible.id]: 'accepted', [legacy.id]: 'held', [revokedLegacy.id]: 'held', [submittedLegacy.id]: 'accepted',
  });
  await assert.rejects(reauthorize({ ticketId: null }), /matching unsent legacy staff message/);
  await assert.rejects(reauthorize({ body: 'Different message' }), /matching unsent legacy staff message/);
  assert.equal((await reauthorize({ reauthorizeLegacy: false })).status, 'held', 'ordinary idempotent replay leaves the job held');
  const recovered = await Promise.allSettled([reauthorize(), reauthorize()]);
  assert.deepEqual(recovered.filter(result => result.status === 'fulfilled').map(result => result.value.id), [legacy.id]);
  await sql`update delivery_jobs set next_at=now() where id=${interrupted.id}`;
  await runJobs(provider, companyId);
  assert.equal((await statuses())[interrupted.id], 'accepted');
  assert.equal((await statuses())[legacy.id], 'accepted');
  assert.deepEqual(submissions, [eligible.id, legacy.id]);
  assert.deepEqual(receipts.sort(), [acknowledged.id, interrupted.id, interrupted.id, submittedLegacy.id].sort());
});

function mailWorkflowRequest(path, companyId, session, method, body) {
  return new Request(`http://localhost${path}?companyId=${companyId}`, {
    method,
    headers: { cookie: `relay_session=${encodeURIComponent(session)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('change approval mail checks current membership and role and reconciles prior submissions', async (t) => {
  const { sql, companyId, otherCompanyId, userId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const addApprover = async () => {
    const { id } = await addUser('it_manager');
    const [person] = await sql`update users set email=${`${id}@example.invalid`} where id=${id} returning id, email`;
    return person;
  };
  const member = await addApprover();
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${member.id}, 'it_manager')`;
  const session = await createSession(userId);
  const submitChange = async (number) => {
    const change = await createChange(companyId, userId, 'it_manager', {
      number, title: 'Replace fixture router', description: 'Fictional change', risk: 1,
      implementationPlan: 'Replace router', testPlan: 'Check fixture connectivity', rollbackPlan: 'Restore router',
    });
    const request = mailWorkflowRequest(`/api/changes/${change.id}`, companyId, session, 'PATCH', {
      version: change.version, status: 'pending_approval',
    });
    const response = await patchChangeRoute(request, { params: Promise.resolve({ changeId: change.id }) });
    assert.equal(response.status, 200, await response.text());
    const jobs = await sql`select id, payload from delivery_jobs where company_id=${companyId} and kind='change_approval'
      and event_key like ${`change-approval:${change.id}:%`}`;
    return new Map(jobs.map(job => [unseal(job.payload).email, job.id]));
  };

  const earlier = await submitChange('FIXTURE-1');
  const interrupted = earlier.get(member.email);
  const initialSubmissions = [];
  await runJobs(async (_url, init) => {
    initialSubmissions.push([init.method, assertSigned(init).get('idempotency-key'), JSON.parse(init.body).to]);
    throw new Error('Fixture lost the provider acknowledgement');
  }, companyId);
  assert.deepEqual(initialSubmissions, [['POST', interrupted, [member.email]]]);

  const demoted = await addApprover();
  const moved = await addApprover();
  const eligible = await addApprover();
  const queued = await submitChange('FIXTURE-2');
  assert.equal(queued.size, 4);
  await sql`update memberships set active=false where company_id=${companyId} and user_id=${member.id}`;
  await sql`update memberships set role='technician' where company_id=${companyId} and user_id=${demoted.id}`;
  await sql`update users set email=${`new-${moved.email}`} where id=${moved.id}`;
  await sql`update delivery_jobs set next_at=now() where id=${interrupted}`;

  const submissions = [];
  const lookups = [];
  const provider = async (url, init) => {
    const headers = assertSigned(init);
    if (init.method === 'POST') submissions.push([headers.get('idempotency-key'), JSON.parse(init.body).to]);
    else {
      lookups.push([init.method, new URL(url).pathname, init.body]);
      if (lookups.length === 1) return new Response(null, { status: 404 });
    }
    return Response.json({ status: 'accepted', provider_message_id: 'approval-fixture-receipt' });
  };
  const status = async id => (await sql`select status from delivery_jobs where id=${id}`)[0].status;
  await runJobs(provider, companyId);
  assert.equal(await status(queued.get(member.email)), 'held');
  assert.equal(await status(queued.get(demoted.email)), 'held');
  assert.equal(await status(queued.get(moved.email)), 'held');
  assert.equal(await status(queued.get(eligible.email)), 'accepted');
  assert.equal(await status(interrupted), 'uncertain');

  await sql`update memberships set active=true where company_id=${companyId} and user_id=${member.id}`;
  await sql`update delivery_jobs set status='processing', managed_claim=${randomUUID()}, next_at=now() where id=${interrupted}`;
  await runJobs(provider, companyId);
  assert.equal(await status(interrupted), 'accepted');
  assert.deepEqual(submissions, [[queued.get(eligible.email), [eligible.email]]]);
  assert.deepEqual(lookups, Array(2).fill(['GET', `/v1/send/${interrupted}`, undefined]));
});

test('nonmaterial change updates preserve one notice for the current approval cycle', async (t) => {
  const { sql, companyId, userId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const approver = await addUser('it_manager');
  const email = `${approver.id}@example.invalid`;
  await sql`update users set email=${email} where id=${approver.id}`;
  const session = await createSession(userId);
  const patchChange = async (change, patch) => {
    const response = await patchChangeRoute(mailWorkflowRequest(`/api/changes/${change.id}`, companyId, session, 'PATCH', {
      version: change.version, ...patch,
    }), { params: Promise.resolve({ changeId: change.id }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.change.status, 'pending_approval');
    assert.equal(body.change.version, change.version + 1);
    return body.change;
  };

  for (const scenario of ['unchanged', 'legacy', 'reapproval']) {
    await t.test(scenario, async () => {
      const draft = await createChange(companyId, userId, 'it_manager', {
        number: `FIXTURE-${scenario}`, title: 'Replace fixture router', description: 'Fictional change', risk: 1,
        implementationPlan: 'Replace router', testPlan: 'Check fixture connectivity', rollbackPlan: 'Restore router',
      });
      let pending = await patchChange(draft, { status: 'pending_approval' });
      const firstVersion = pending.version;
      if (scenario === 'legacy') await sql`update changes set approval_version=null where id=${draft.id}`;
      if (scenario === 'reapproval') pending = await patchChange(pending, { title: 'Replace fixture switch' });
      const noticeVersion = pending.version;
      await patchChange(pending, { outcome: 'Recorded during planning' });

      const sends = [];
      await runJobs(async (_url, init) => {
        sends.push([init.method, assertSigned(init).get('idempotency-key'), JSON.parse(init.body).to]);
        return Response.json({ status: 'accepted', provider_message_id: 'change-cycle-receipt' });
      }, companyId);
      const jobs = await sql`select id, event_key, status from delivery_jobs where company_id=${companyId}
        and kind='change_approval' and event_key like ${`change-approval:${draft.id}:%`}`;
      assert.equal(jobs.length, scenario === 'reapproval' ? 2 : 1);
      const current = jobs.find(job => job.event_key === `change-approval:${draft.id}:${noticeVersion}:${approver.id}`);
      assert.equal(current?.status, 'accepted');
      assert.deepEqual(sends, [['POST', current.id, [email]]]);
      if (scenario === 'reapproval') {
        assert.equal(jobs.find(job => job.event_key === `change-approval:${draft.id}:${firstVersion}:${approver.id}`)?.status, 'held');
      }
    });
  }
});

test('catalog approval mail is held after reassignment or loss of company membership', async (t) => {
  const { sql, companyId, userId, requesterId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const previous = await addUser('approver');
  await sql`update users set email=${`${previous.id}@example.invalid`} where id=${previous.id}`;
  await sql`update memberships set manager_id=${previous.id} where company_id=${companyId} and user_id=${requesterId}`;
  const requesterSession = await createSession(requesterId);
  const managerSession = await createSession(userId);
  const createCatalog = async () => {
    const response = await createCatalogRoute(mailWorkflowRequest('/api/catalog', companyId, requesterSession, 'POST', {
      itemType: 'software', formData: { software: 'Editor', licenseType: 'Named', reason: 'Fictional request' },
    }));
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    return body.request.id;
  };
  const reassigned = await createCatalog();
  const revoked = await createCatalog();
  const replacement = await addUser('approver');
  const [{ email }] = await sql`update users set email=${`${replacement.id}@example.invalid`} where id=${replacement.id} returning email`;
  const response = await catalogApprovalRoute(
    mailWorkflowRequest(`/api/catalog/${reassigned}/approvals`, companyId, managerSession, 'POST', {
      action: 'reassign', stage: 'manager', approverId: replacement.id,
    }), { params: Promise.resolve({ requestId: reassigned }) },
  );
  assert.equal(response.status, 200, await response.text());

  // Keep the old approver active for the first request so that only reassignment can block that notice.
  await sql`update delivery_jobs set next_at=now()+interval '1 day' where company_id=${companyId}
    and event_key like ${`approval:${revoked}:%`}`;
  const calls = [];
  const provider = async (_url, init) => {
    calls.push([init.method, assertSigned(init).get('idempotency-key'), JSON.parse(init.body).to]);
    return Response.json({ status: 'accepted', provider_message_id: 'catalog-fixture-receipt' });
  };
  await runJobs(provider, companyId);
  await sql`update memberships set active=false where company_id=${companyId} and user_id=${previous.id}`;
  await sql`update delivery_jobs set next_at=now() where company_id=${companyId} and event_key like ${`approval:${revoked}:%`}`;
  await runJobs(provider, companyId);

  const jobs = await sql`select id, event_key, status from delivery_jobs where company_id=${companyId} and kind='approval'`;
  const accepted = jobs.find(job => job.event_key.startsWith(`approval:${reassigned}:`) && job.event_key.endsWith(`:${replacement.id}`));
  assert.equal(accepted?.status, 'accepted');
  assert.deepEqual(calls, [['POST', accepted.id, [email]]]);
  assert.deepEqual(jobs.filter(job => job.event_key.endsWith(`:${previous.id}`))
    .map(job => [job.event_key.split(':')[1], job.status]).sort(), [[reassigned, 'held'], [revoked, 'held']].sort());
});

test('managed inbox atomically links existing and new tickets and refuses unauthorized envelope and sender', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  setManagedMailEnv(t, { NEANDER_EMAIL_INBOUND_ADDRESS: 'mailbox@example.invalid' });
  await sql`update companies set active=false where id=${otherCompanyId}`;
  const [{ email: member }] = await sql`update users set email='relay-member@example.invalid' where id=${requesterId} returning email`;
  const stranger = await addUser('requester');
  const old = await createTicket(companyId, requesterId, 'requester', {
    type: 'incident', subject: 'Historical ticket', description: 'Original issue', impact: 3, urgency: 3,
  });
  const legacyMessageId = '<existing-outbound@example.invalid>';
  await sql`insert into delivery_jobs(company_id,kind,event_key,payload,status,ticket_id,outbound_message_id)
    values(${companyId},'ticket_reply','old-thread',${seal({})},'sent',${old.id},${legacyMessageId})`;
  const fresh = incoming({ from: member, subject: 'New mailbox request' });
  const history = incoming({ from: member, in_reply_to: legacyMessageId, subject: 'Changed reply subject', text: 'Historical thread still matches' });
  const strangerReply = incoming({ from: stranger.email, to: [ticketReplyAddress(old.id)], text: 'Do not attach' });
  const wrongProject = incoming({ from: member, to: ['another-project@example.invalid'] });
  const failedDmarc = incoming({ from: member, sender_authenticated: false });
  const auto = incoming({ from: member, headers: { 'Auto-Submitted': 'auto-replied' } });
  const receiptIds = [fresh, history, strangerReply, wrongProject, failedDmarc, auto].map(row => row.receipt_id);
  t.after(async () => {
    const clean = getSql();
    await clean.query('delete from managed_mail_receipts where receipt_id = any($1::text[])', [receiptIds]);
  });
  await assert.rejects(pollManagedInbox(async () => new Response(null, { status: 403 })), { status: 403 });

  const next = randomUUID().replaceAll('-', '');
  const cursors = [];
  const pages = async (url, init) => {
    assertSigned(init);
    const cursor = new URL(url).searchParams.get('cursor');
    cursors.push(cursor);
    return Response.json(cursor ? {
      messages: [fresh, history, strangerReply, wrongProject, failedDmarc, auto], cursor: null,
    } : { messages: [], cursor: next });
  };
  const results = await Promise.all([pollManagedInbox(pages), pollManagedInbox(pages)]);
  assert.equal(cursors.filter(value => value === next).length, 1);
  assert.equal(results.reduce((sum, result) => sum + result.processed, 0), 2);
  assert.equal(results.reduce((sum, result) => sum + result.rejected, 0), 3);
  assert.equal(results.reduce((sum, result) => sum + result.suppressed, 0), 1);

  const [{ ticket_id: newTicket }] = await sql`select ticket_id from mailbox_messages where message_id=${fresh.message_id}`;
  assert.ok(newTicket && newTicket !== old.id);
  const [oldMessage] = await sql`select ticket_id from mailbox_messages where message_id=${history.message_id}`;
  assert.equal(oldMessage.ticket_id, old.id);
  assert.equal((await sql`select count(*)::int as n from mailbox_messages where company_id=${companyId}`)[0].n, 2);
  const note = await addMessage(companyId, userId, 'it_manager', newTicket, 'Public staff update', 'public');
  const [job] = await sql`select id from delivery_jobs where event_key=${'reply:' + note.id}`;
  const outboundRequests = new Map();
  await runJobs(async (_url, init) => {
    const key = assertSigned(init).get('idempotency-key');
    outboundRequests.set(key, JSON.parse(init.body));
    return Response.json({ status: 'queued' }, { status: 202 });
  }, companyId);
  const alias = outboundRequests.get(job.id).reply_to;
  assert.equal(alias, ticketReplyAddress(newTicket));
  const reply = incoming({ from: member, to: [alias], in_reply_to: '<ses-new-id@email.amazonses.com>',
    subject: 'Different subject without Relay marker', text: 'Reply before provider acceptance is polled' });
  const repeatedRfcId = incoming({ ...reply, receipt_id: randomUUID().replaceAll('-', '') });
  receiptIds.push(reply.receipt_id, repeatedRfcId.receipt_id);
  const completed = await pollManagedInbox(inboxFixture([reply, repeatedRfcId]));
  assert.deepEqual(completed, { processed: 1, duplicate: 1, rejected: 0, suppressed: 0 });
  const [{ n }] = await sql`select count(*)::int as n from ticket_messages where ticket_id=${newTicket} and author_user_id=${requesterId}`;
  assert.equal(n, 1);

  const restart = `
    import assert from 'node:assert/strict';
    import { pollManagedInbox } from './lib/mail/inbox.ts';
    import { getSql } from './db/client.ts';
    try {
      const result = await pollManagedInbox(async () => Response.json({ messages: [JSON.parse(process.env.FIXTURE_INBOUND)], cursor: null }));
      assert.deepEqual(result, { processed: 0, duplicate: 1, rejected: 0, suppressed: 0 });
    } finally { await getSql().end(); }
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', restart], {
    env: { ...process.env, FIXTURE_INBOUND: JSON.stringify(reply) },
  });

  const transient = incoming({ from: member, subject: 'Rollback on queue error' });
  receiptIds.push(transient.receipt_id);
  const queueKey = process.env.RELAY_QUEUE_SECRET;
  delete process.env.RELAY_QUEUE_SECRET;
  try { await assert.rejects(pollManagedInbox(inboxFixture([transient])), /RELAY_QUEUE_SECRET/); }
  finally { process.env.RELAY_QUEUE_SECRET = queueKey; }
  assert.equal((await sql`select count(*)::int as n from managed_mail_receipts where receipt_id=${transient.receipt_id}`)[0].n, 0);
  assert.equal((await sql`select count(*)::int as n from tickets where company_id=${companyId} and subject=${transient.subject}`)[0].n, 0);
  assert.equal((await pollManagedInbox(inboxFixture([transient]))).processed, 1);
});

test('bounded inbox polling resumes after a process restart and starts a fresh sweep', async (t) => {
  const { sql, companyId, requesterId, otherCompanyId } = await fixture(t);
  const address = 'bounded-mailbox@example.invalid';
  setManagedMailEnv(t, { NEANDER_EMAIL_INBOUND_ADDRESS: address });
  await sql`update companies set active=false where id=${otherCompanyId}`;
  const [{ email }] = await sql`select email from users where id=${requesterId}`;
  const later = incoming({ from: email, to: [address], subject: 'Mail after the third page' });
  const lateInsert = incoming({ from: email, to: [address], subject: 'Mail inserted behind the saved cursor' });
  t.after(() => getSql().query('delete from managed_mail_receipts where receipt_id=any($1::text[])', [[later.receipt_id, lateInsert.receipt_id]]));
  t.after(() => getSql().query('delete from managed_mail_inbox where address=$1', [address]));

  const cursors = ['0000000000000001', '0000000000000002', '0000000000000003'];
  let page = 0;
  const first = await pollManagedInbox(async (url, init) => {
    assertSigned(init);
    assert.equal(new URL(url).searchParams.get('cursor'), page ? cursors[page - 1] : null);
    return Response.json({ messages: [], cursor: cursors[page++] });
  });
  assert.equal(page, 3);
  assert.equal(first.processed, 0);
  assert.equal((await sql`select cursor from managed_mail_inbox where address=${address}`)[0].cursor, cursors[2]);

  const restart = `
    import assert from 'node:assert/strict';
    import { pollManagedInbox } from './lib/mail/inbox.ts';
    import { getSql } from './db/client.ts';
    try {
      const out = await pollManagedInbox(async url => {
        assert.equal(new URL(url).searchParams.get('cursor'), process.env.FIXTURE_CURSOR);
        return Response.json({ messages: [JSON.parse(process.env.FIXTURE_INBOUND)], cursor: null });
      });
      assert.equal(out.processed, 1);
    } finally { await getSql().end(); }
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', restart], {
    env: { ...process.env, FIXTURE_CURSOR: cursors[2], FIXTURE_INBOUND: JSON.stringify(later) },
  });
  assert.equal((await sql`select cursor from managed_mail_inbox where address=${address}`)[0].cursor, null);
  const next = await pollManagedInbox(async (url, init) => {
    assertSigned(init);
    assert.equal(new URL(url).searchParams.has('cursor'), false);
    return Response.json({ messages: [later, lateInsert], cursor: null });
  });
  assert.deepEqual(next, { processed: 1, duplicate: 1, rejected: 0, suppressed: 0 });
  assert.equal((await sql`select count(*)::int as n from tickets where company_id=${companyId}`)[0].n, 2);
});

after(() => getSql().end());
