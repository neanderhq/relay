import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { createSession, getSession } from '../lib/auth/service.ts';
import { hashPassword } from '../lib/auth/crypto.ts';
import { updatePerson } from '../lib/people/service.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
import { seal, unseal } from '../lib/jobs/queue.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { assertSigned, managedMailSettings } from './managed-mail-fixture.mjs';
import { addMessage, createTicket, getTicket, updateTicket } from '../lib/tickets/service.ts';
import { createCatalogRequest, decideCatalogApproval } from '../lib/catalog/service.ts';
import { createPolicy } from '../lib/sla/service.ts';
import { NotFoundError } from '../lib/validation.ts';
import { POST as signInRoute } from '../app/api/auth/sign-in/route.ts';
import { POST as signOutRoute } from '../app/api/auth/sign-out/route.ts';
import { POST as acceptInvitationRoute } from '../app/api/auth/invitations/accept/route.ts';
import { GET as listPeopleRoute, POST as peopleRoute } from '../app/api/people/route.ts';
import { GET as ticketRoute } from '../app/api/tickets/[ticketId]/route.ts';
import { POST as archiveRoute, DELETE as restoreArchiveRoute } from '../app/api/tickets/[ticketId]/archive/route.ts';
import { POST as satisfactionRoute } from '../app/api/tickets/[ticketId]/satisfaction/route.ts';
import { POST as outboundRoute } from '../app/api/mail/outbound/route.ts';
import { GET as listJobsRoute, POST as retryJobRoute } from '../app/api/jobs/route.ts';
import { POST as jobsTickRoute } from '../app/api/jobs/tick/route.ts';
import { GET as reportsRoute } from '../app/api/reports/route.ts';
import { GET as reportExportRoute } from '../app/api/reports/export/route.ts';
import { GET as auditExportRoute } from '../app/api/reports/export/audit/route.ts';
import { GET as approvalReportRoute } from '../app/api/reports/approvals/route.ts';
import { GET as satisfactionReportRoute } from '../app/api/reports/satisfaction/route.ts';

// Routes that read cookies through next/headers get the session from globalThis.__relayTestSession.
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'next/headers' ? 'next/headers.js' : specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('/next/headers.js')) return { format: 'module', source: 'export async function cookies() { return { get: () => ({ value: globalThis.__relayTestSession }) }; }', shortCircuit: true };
    return nextLoad(url, context);
  },
});

const call = (route, path, session, { method = 'GET', body, params, headers: extra = {} } = {}) => {
  globalThis.__relayTestSession = session;
  const headers = { ...extra };
  if (session) headers.cookie = `relay_session=${encodeURIComponent(session)}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const request = new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return params ? route(request, { params: Promise.resolve(params) }) : route(request);
};
const cookieToken = (response) => decodeURIComponent(/relay_session=([^;]*)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '');
const ticketInput = (subject) => ({ type: 'incident', subject, description: 'Details', impact: 3, urgency: 3 });
const withEnv = async (values, run) => {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return await run(); } finally { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
};

test('platform, people, mail jobs, reports and recovery requirements run against PostgreSQL', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser, trackUser } = await fixture(t);
  const managerSession = await createSession(userId);
  const requesterSession = await createSession(requesterId);
  const password = 'Correct-horse-battery-9';

  await t.test('sign-in issues a session cookie and rejects bad, inactive or member-less accounts', async () => {
    const person = await addUser('technician', companyId, 'Sign-in technician');
    await sql`update users set password_hash=${await hashPassword(password)} where id=${person.id}`;
    const ok = await call(signInRoute, '/api/auth/sign-in', undefined, { method: 'POST', body: { email: person.email.toUpperCase(), password } });
    assert.equal(ok.status, 200);
    const { user } = await ok.json();
    assert.deepEqual({ id: user.id, companyId: user.companyId, role: user.role }, { id: person.id, companyId, role: 'technician' });
    assert.match(ok.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Lax/);
    assert.equal((await getSession(cookieToken(ok), companyId))?.user.id, person.id);

    const wrong = await call(signInRoute, '/api/auth/sign-in', undefined, { method: 'POST', body: { email: person.email, password: 'wrong-password-123' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    await sql`update memberships set active=false where user_id=${person.id}`;
    assert.equal((await call(signInRoute, '/api/auth/sign-in', undefined, { method: 'POST', body: { email: person.email, password } })).status, 401);
    await sql`update memberships set active=true where user_id=${person.id}`;
    await sql`update users set active=false where id=${person.id}`;
    assert.equal((await call(signInRoute, '/api/auth/sign-in', undefined, { method: 'POST', body: { email: person.email, password } })).status, 401);
  });

  await t.test('sign-out revokes the session, and revoked or expired cookies are refused by routes', async () => {
    const person = await addUser('technician', companyId, 'Sign-out technician');
    const token = await createSession(person.id);
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Session check'));
    assert.equal((await call(ticketRoute, `/api/tickets/${ticket.id}?companyId=${companyId}`, token, { params: { ticketId: ticket.id } })).status, 200);
    const out = await call(signOutRoute, '/api/auth/sign-out', token, { method: 'POST' });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie') ?? '', /relay_session=; .*Max-Age=0/);
    assert.equal(await getSession(token), null);
    assert.equal((await call(ticketRoute, `/api/tickets/${ticket.id}?companyId=${companyId}`, token, { params: { ticketId: ticket.id } })).status, 401);

    const expired = await createSession(person.id);
    await sql`update sessions set expires_at=now() - interval '1 minute' where user_id=${person.id} and revoked_at is null`;
    assert.equal(await getSession(expired), null);
    assert.equal((await call(ticketRoute, `/api/tickets/${ticket.id}?companyId=${companyId}`, expired, { params: { ticketId: ticket.id } })).status, 401);
  });

  await t.test('departments, sites and groups are company-scoped, audited and assignable', async () => {
    const created = {};
    for (const type of ['department', 'site', 'group']) {
      const response = await call(peopleRoute, `/api/people?companyId=${companyId}`, managerSession, { method: 'POST', body: { type, name: `CI ${type}`, sensitive: type === 'group' } });
      assert.equal(response.status, 201, await response.clone().text());
      created[type] = await response.json();
      assert.equal(created[type].companyId, companyId);
    }
    assert.equal(created.group.sensitive, true);
    const actions = (await sql`select action from people_audit where company_id=${companyId} and action in ('departments.created','sites.created','groups.created')`).map((row) => row.action).sort();
    assert.deepEqual(actions, ['departments.created', 'groups.created', 'sites.created']);
    const requesterRoute = await call(peopleRoute, `/api/people?companyId=${companyId}`, requesterSession, { method: 'POST', body: { type: 'department', name: 'Requester department' } });
    assert.equal(requesterRoute.status, 403);

    const person = await addUser('technician', companyId, 'Assigned technician');
    const updated = await updatePerson(companyId, userId, 'it_manager', person.id, { departmentId: created.department.id, siteId: created.site.id, groupId: created.group.id });
    assert.deepEqual({ departmentId: updated.departmentId, siteId: updated.siteId, groupId: updated.groupId }, { departmentId: created.department.id, siteId: created.site.id, groupId: created.group.id });
    const [audit] = await sql`select details from people_audit where company_id=${companyId} and action='person.updated' and target_user_id=${person.id}`;
    assert.equal(audit.details.changes.departmentId, created.department.id);
    const otherPerson = await addUser('technician', otherCompanyId);
    await assert.rejects(() => updatePerson(otherCompanyId, otherPerson.id, 'admin', otherPerson.id, { departmentId: created.department.id }));
    const listed = await call(listPeopleRoute, `/api/people?companyId=${companyId}`, managerSession);
    assert.equal(listed.status, 200);
    assert.match(await listed.text(), /CI department/);
  });

  await t.test('the invitation accept route creates a session once and rejects replay', async () => {
    const email = `invite-${companyId}@example.test`;
    await sendInvitation(companyId, userId, 'it_manager', email, 'technician');
    const [job] = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='invitation' order by created_at desc limit 1`;
    const token = new URL(unseal(job.payload).actionUrl).searchParams.get('token');
    const accepted = await call(acceptInvitationRoute, '/api/auth/invitations/accept', undefined, { method: 'POST', body: { token, name: 'Invited technician', password } });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.deepEqual(await accepted.json(), { companyId });
    const session = await getSession(cookieToken(accepted), companyId);
    assert.equal(session?.membership.role, 'technician');
    if (session) trackUser(session.user.id);
    const replay = await call(acceptInvitationRoute, '/api/auth/invitations/accept', undefined, { method: 'POST', body: { token, name: 'Replay', password } });
    assert.equal(replay.status, 400);
  });

  await t.test('outbound mail is queued by staff only and uncertain submissions back off and cannot be replayed manually', async (t) => {
    const recipient = await addUser('requester', companyId, 'Mail recipient');
    await sql`update users set email=${`recipient-${recipient.id}@example.invalid`} where id=${recipient.id}`;
    const denied = await call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, requesterSession, { method: 'POST', body: { userId: recipient.id, subject: 'Hi', body: 'Body', idempotencyKey: 'denied' } });
    assert.equal(denied.status, 403);
    const queued = await call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, managerSession, { method: 'POST', body: { userId: recipient.id, subject: 'Retry check', body: 'Body', idempotencyKey: 'retry-check' } });
    assert.equal(queued.status, 201, await queued.clone().text());
    const foreign = await call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, managerSession, { method: 'POST', body: { userId: (await addUser('requester', otherCompanyId)).id, subject: 'Hi', body: 'Body', idempotencyKey: 'foreign' } });
    assert.equal(foreign.status, 400);
    const [job] = await sql`select id, status from delivery_jobs where company_id=${companyId} and event_key='retry-check' and status='pending'`;
    assert.ok(job, 'outbound email is queued as a pending delivery job');

    let calls = 0;
    const unavailable = async (_url, init) => { assertSigned(init); calls++; return new Response(JSON.stringify({ message: 'Provider unavailable' }), { status: 503 }); };
    await withEnv(managedMailSettings, async () => {
      await runJobs(unavailable, companyId);
      const [first] = await sql`select status, attempts, next_at, last_error from delivery_jobs where id=${job.id}`;
      assert.deepEqual({ status: first.status, attempts: first.attempts, lastError: first.last_error }, { status: 'retry', attempts: 1, lastError: 'Managed queue acknowledgement unavailable; retrying the same key and request' });
      assert.ok(new Date(first.next_at).getTime() > Date.now() + 60_000, 'retry is delayed with backoff');
      await runJobs(unavailable, companyId);
      assert.equal(calls, 1, 'a delayed retry is not resent early');
      await sql`update delivery_jobs set attempts=4, next_at=now() where id=${job.id}`;
      await runJobs(unavailable, companyId);
      const [last] = await sql`select status, attempts from delivery_jobs where id=${job.id}`;
      assert.deepEqual({ ...last }, { status: 'uncertain', attempts: 5 });
      const refused = await call(retryJobRoute, '/api/jobs?companyId=' + companyId, managerSession, { method: 'POST', body: { jobId: job.id } });
      assert.equal(refused.status, 409, 'an ambiguous send cannot be manually replayed');
    });
    assert.equal((await sql`select count(*)::int as n from delivery_attempts where job_id=${job.id}`)[0].n, 2);

    const listed = await call(listJobsRoute, `/api/jobs?companyId=${companyId}`, managerSession);
    assert.equal(listed.status, 200);
    assert.ok((await listed.json()).jobs.some((row) => row.id === job.id && row.status === 'uncertain'));
    assert.equal((await call(retryJobRoute, `/api/jobs?companyId=${companyId}`, requesterSession, { method: 'POST', body: { jobId: job.id } })).status, 403);
    // A definite validation failure remains manually recoverable under the same managed key.
    const other = await call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, managerSession, {
      method: 'POST', body: { userId: recipient.id, subject: 'Definite failure check', body: 'Body', idempotencyKey: 'definite-failure' },
    });
    assert.equal(other.status, 201);
    const [definite] = await sql`select id from delivery_jobs where company_id=${companyId} and event_key='definite-failure'`;
    await withEnv(managedMailSettings, () => runJobs(async (_url, init) => {
      assert.equal(assertSigned(init).get('idempotency-key'), definite.id);
      return Response.json({ error: 'Invalid email request' }, { status: 400 });
    }, companyId));
    assert.equal((await sql`select status from delivery_jobs where id=${definite.id}`)[0].status, 'failed');
    const retried = await call(retryJobRoute, `/api/jobs?companyId=${companyId}`, managerSession, { method: 'POST', body: { jobId: definite.id } });
    assert.equal(retried.status, 200);
    assert.deepEqual({ ...(await sql`select status, attempts from delivery_jobs where id=${definite.id}`)[0] }, { status: 'pending', attempts: 0 });
    assert.equal((await call(retryJobRoute, `/api/jobs?companyId=${companyId}`, managerSession, { method: 'POST', body: { jobId: definite.id } })).status, 409);
    await withEnv(managedMailSettings, () => runJobs(async (_url, init) => {
      assert.equal(assertSigned(init).get('idempotency-key'), definite.id);
      return Response.json({ status: 'accepted', provider_message_id: 'provider-1' });
    }, companyId));
    assert.deepEqual({ ...(await sql`select status, provider_id from delivery_jobs where id=${definite.id}`)[0] }, { status: 'accepted', provider_id: 'provider-1' });

    const legacyInput = { userId: recipient.id, subject: 'Original staff message', body: 'Original body', idempotencyKey: 'held-staff-mail' };
    const [legacy] = await sql`insert into delivery_jobs (company_id, kind, event_key, payload, status)
      values (${companyId}, 'ticket_reply', ${legacyInput.idempotencyKey}, ${seal({
        toAddress: `recipient-${recipient.id}@example.invalid`, subject: legacyInput.subject, body: legacyInput.body,
      })}, 'held') returning id`;
    t.after(() => sql`delete from delivery_jobs where id=${legacy.id}`);
    const confirm = (session) => call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, session, {
      method: 'POST', body: { ...legacyInput, reauthorizeLegacy: true },
    });
    assert.equal((await confirm(requesterSession)).status, 403);
    const confirmed = await confirm(managerSession);
    assert.equal(confirmed.status, 201, await confirmed.clone().text());
    const { email } = await confirmed.json();
    assert.equal(email.id, legacy.id);
    assert.equal(email.status, 'pending');
    assert.equal(unseal(email.payload).recipientUserId, recipient.id);
  });

  await t.test('legacy staff mail can be reauthorized after a definite request rejection', async () => {
    const recipient = await addUser('requester', companyId, 'Legacy mail recipient');
    const toAddress = `${recipient.id}@example.invalid`;
    await sql`update users set email=${toAddress} where id=${recipient.id}`;
    const input = { userId: recipient.id, subject: 'Legacy staff update', body: 'Fictional message', reauthorizeLegacy: true };
    const payload = seal({ toAddress, subject: input.subject, body: input.body });
    const request = JSON.stringify({ to: [toAddress], subject: input.subject, text: 'Original rendering of the fictional message' });
    const frozenRequest = seal(request);
    // Seed the state left by the pre-upgrade worker after an HTTP 400.
    const rejectedJob = async (key) => {
      const [job] = await sql`insert into delivery_jobs (company_id, kind, event_key, payload, status, attempts, managed_request)
        values (${companyId}, 'ticket_reply', ${key}, ${payload}, 'failed', 1, ${frozenRequest}) returning id`;
      await sql`insert into delivery_attempts (job_id, status, detail)
        values (${job.id}, 'failed', 'Managed email rejected the request format')`;
      return job.id;
    };
    const definiteKey = 'legacy-format-rejection';
    const ambiguousKey = 'legacy-ambiguous-before-rejection';
    const interruptedKey = 'legacy-interrupted-after-rejection';
    const definiteId = await rejectedJob(definiteKey);
    const ambiguousId = await rejectedJob(ambiguousKey);
    const interruptedId = await rejectedJob(interruptedKey);
    await sql`insert into delivery_attempts (job_id, status, detail, created_at)
      values (${ambiguousId}, 'retry', 'Managed queue acknowledgement unavailable', now() - interval '1 minute')`;
    await sql`update delivery_jobs set status='processing', managed_claim=${randomUUID()}, attempts=0, next_at=now()
      where id=${interruptedId}`;

    const retry = (jobId) => call(retryJobRoute, `/api/jobs?companyId=${companyId}`, managerSession, { method: 'POST', body: { jobId } });
    const confirm = (idempotencyKey) => call(outboundRoute, `/api/mail/outbound?companyId=${companyId}`, managerSession, {
      method: 'POST', body: { ...input, idempotencyKey },
    });
    assert.equal((await retry(definiteId)).status, 200);
    assert.equal((await retry(ambiguousId)).status, 200);

    const submissions = [];
    const lookups = [];
    const tick = () => withEnv(managedMailSettings, () => runJobs(async (url, init) => {
      if (init.method === 'POST') {
        submissions.push({ key: new Headers(init.headers).get('idempotency-key'), request: init.body });
        return Response.json({ status: 'accepted', provider_message_id: 'legacy-fixture-receipt' });
      }
      assert.equal(init.method, 'GET');
      lookups.push(new URL(url).pathname.split('/').at(-1));
      return new Response(null, { status: 404 });
    }, companyId));
    await tick();
    assert.deepEqual(submissions, []);
    assert.deepEqual(lookups.sort(), [ambiguousId, interruptedId].sort());
    assert.equal((await sql`select status from delivery_jobs where id=${definiteId}`)[0].status, 'held');
    assert.equal((await confirm(ambiguousKey)).status, 409);
    assert.equal((await confirm(interruptedKey)).status, 409);

    const confirmed = await confirm(definiteKey);
    assert.equal(confirmed.status, 201, await confirmed.clone().text());
    assert.equal((await confirmed.json()).email.id, definiteId);
    await tick();
    assert.deepEqual(submissions, [{ key: definiteId, request }]);
    const [delivered] = await sql`select status, managed_request from delivery_jobs where id=${definiteId}`;
    assert.deepEqual({ ...delivered }, { status: 'accepted', managed_request: frozenRequest });
  });

  await t.test('the scheduler tick endpoint requires its bearer secret', async () => {
    await withEnv({ JOB_TICK_SECRET: 'isolated-integration-test-job-tick-secret' }, async () => {
      assert.equal((await call(jobsTickRoute, '/api/jobs/tick', undefined, { method: 'POST' })).status, 401);
      assert.equal((await call(jobsTickRoute, '/api/jobs/tick', undefined, { method: 'POST', headers: { authorization: 'Bearer wrong-secret-wrong-secret-wrong-secret' } })).status, 401);
      const ok = await call(jobsTickRoute, '/api/jobs/tick', undefined, { method: 'POST', headers: { authorization: 'Bearer isolated-integration-test-job-tick-secret' } });
      assert.equal(ok.status, 200, await ok.clone().text());
      const body = await ok.json();
      assert.ok('sla' in body && typeof body.mail.processed === 'number');
    });
  });

  await t.test('reports compute backlog, aging, workload, resolution, SLA and satisfaction for authorized staff', async () => {
    // The second fixture company has no tickets from other subtests, so the report totals are exact.
    const reportCompany = otherCompanyId;
    const manager = await addUser('it_manager', reportCompany, 'Report manager');
    const technician = await addUser('technician', reportCompany, 'Report technician');
    const reporter = await addUser('requester', reportCompany, 'Report requester');
    const session = await createSession(manager.id);
    await createPolicy(reportCompany, 'it_manager', { name: 'Report SLA', timezone: 'UTC' });
    const open = await createTicket(reportCompany, reporter.id, 'requester', ticketInput('Open new'));
    const old = await createTicket(reportCompany, reporter.id, 'requester', ticketInput('Open old'));
    const done = await createTicket(reportCompany, reporter.id, 'requester', ticketInput('Resolved'));
    await sql`update tickets set created_at=now() - interval '10 days', assignee_id=${technician.id} where id=${old.id}`;
    await sql`update tickets set assignee_id=null where id=${open.id}`;
    const current = (await sql`select version from tickets where id=${done.id}`)[0];
    await updateTicket(reportCompany, manager.id, 'it_manager', done.id, { version: current.version, status: 'resolved', resolution: 'Fixed' });
    await sql`update ticket_sla_snapshots set response_breached=true where ticket_id=${old.id}`;
    await sql`insert into ticket_satisfaction (company_id, ticket_id, respondent_id, rating) values (${reportCompany}, ${done.id}, ${reporter.id}, 4)`;

    const response = await call(reportsRoute, `/api/reports?companyId=${reportCompany}`, session);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.backlog, 2);
    assert.equal(data.resolved, 1);
    assert.equal(data.agingBuckets.under24Hours, 1);
    assert.equal(data.agingBuckets.from8To30Days, 1);
    assert.equal(data.workload[technician.id], 1);
    assert.equal(data.sla.responseBreached, 1);
    assert.deepEqual(data.satisfaction, { responses: 1, average: 4, positive: 1 });
    const reporterSession = await createSession(reporter.id);
    assert.equal((await call(reportsRoute, `/api/reports?companyId=${reportCompany}`, reporterSession)).status, 403);

    const exported = await call(reportExportRoute, `/api/reports/export?companyId=${reportCompany}`, session);
    assert.equal(exported.status, 200);
    const bytes = Buffer.from(await exported.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV starts with a UTF-8 BOM');
    const csv = bytes.toString('utf8');
    for (const subject of ['Open new', 'Open old', 'Resolved']) assert.match(csv, new RegExp(subject));
    assert.match(csv, /assigneeName/);
    assert.doesNotMatch(csv.split('\r\n', 1)[0], /assigneeId/);
    assert.match(csv, /Report technician/);
    assert.deepEqual({ ...(await sql`select report_type, row_count, actor_user_id from report_exports where company_id=${reportCompany}`)[0] }, { report_type: 'tickets', row_count: 3, actor_user_id: manager.id });
    assert.equal((await call(reportExportRoute, `/api/reports/export?companyId=${reportCompany}`, reporterSession)).status, 403);

    const audit = await call(auditExportRoute, `/api/reports/export/audit?companyId=${reportCompany}`, session);
    assert.equal(audit.status, 200);
    const auditCsv = await audit.text();
    assert.match(auditCsv, new RegExp(done.id));
    assert.match(auditCsv, /ticket\.created/);
    assert.match(auditCsv.split('\r\n', 1)[0], /actorName/);
    assert.doesNotMatch(auditCsv.split('\r\n', 1)[0], /actorUserId/);
    assert.match(auditCsv, /Report manager/);
  });

  await t.test('requesters submit one bounded satisfaction rating and approval reports count real decisions', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Rate me'));
    const path = `/api/tickets/${ticket.id}/satisfaction?companyId=${companyId}`;
    const params = { ticketId: ticket.id };
    assert.equal((await call(satisfactionRoute, path, requesterSession, { method: 'POST', params, body: { rating: 9 } })).status, 400);
    const rated = await call(satisfactionRoute, path, requesterSession, { method: 'POST', params, body: { rating: 5, comment: ' Great ' } });
    assert.equal(rated.status, 201);
    assert.equal((await rated.json()).satisfaction.comment, 'Great');
    assert.equal((await call(satisfactionRoute, path, requesterSession, { method: 'POST', params, body: { rating: 4 } })).status, 409);
    const otherRequester = await createSession((await addUser('requester')).id);
    assert.equal((await call(satisfactionRoute, path, otherRequester, { method: 'POST', params, body: { rating: 1 } })).status, 404);
    const summary = await call(satisfactionReportRoute, `/api/reports/satisfaction?companyId=${companyId}`, managerSession);
    assert.equal(summary.status, 200);
    assert.deepEqual(await summary.json(), { responses: 1, average: 5, positive: 1 });

    await addUser('technician');
    const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', { model: 'Report laptop', startDate: '2027-01-01', reason: 'Approval report' });
    const [manager] = await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='manager'`;
    const [{ role: managerRole }] = await sql`select role from memberships where company_id=${companyId} and user_id=${manager.approver_id}`;
    await decideCatalogApproval(companyId, manager.approver_id, managerRole, request.id, 'manager', 'approved', request.revision);
    const approvals = await call(approvalReportRoute, `/api/reports/approvals?companyId=${companyId}`, managerSession);
    assert.equal(approvals.status, 200);
    assert.deepEqual(await approvals.json(), { total: 2, approved: 1, rejected: 0, pending: 1, byStage: { manager: 1, service_owner: 1 } });
  });

  await t.test('an archived ticket is hidden from its requester until it is restored', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Archive and restore'));
    await addMessage(companyId, requesterId, 'requester', ticket.id, 'Requester note', 'public');
    const params = { ticketId: ticket.id };
    const path = `/api/tickets/${ticket.id}/archive?companyId=${companyId}`;
    assert.equal((await call(archiveRoute, path, managerSession, { method: 'POST', params, body: { reason: '' } })).status, 400);
    assert.equal((await call(archiveRoute, path, managerSession, { method: 'POST', params, body: { reason: 'Retention' } })).status, 201);
    await assert.rejects(() => getTicket(companyId, requesterId, 'requester', ticket.id), NotFoundError);
    assert.equal((await call(ticketRoute, `/api/tickets/${ticket.id}?companyId=${companyId}`, requesterSession, { params })).status, 404);
    assert.equal((await getTicket(companyId, userId, 'it_manager', ticket.id)).ticket.id, ticket.id);
    assert.equal((await call(restoreArchiveRoute, path, requesterSession, { method: 'DELETE', params })).status, 403);
    const restored = await call(restoreArchiveRoute, path, managerSession, { method: 'DELETE', params });
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).archive.restoredBy, userId);
    const visible = await getTicket(companyId, requesterId, 'requester', ticket.id);
    assert.equal(visible.messages.length, 1);
    assert.equal((await call(restoreArchiveRoute, path, managerSession, { method: 'DELETE', params })).status, 404);
  });
});
