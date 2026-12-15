import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { setManagedMailEnv } from './managed-mail-fixture.mjs';
import { seal, unseal } from '../lib/jobs/queue.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { requestBreakGlassRecovery } from '../lib/auth/service.ts';
import { POST as requestRecovery } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPassword } from '../app/api/auth/recovery/reset/route.ts';
import { POST as setRecoveryOwner } from '../app/api/recovery/owner/route.ts';
import { GET as exportAudit } from '../app/api/reports/export/audit/route.ts';

process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.RELAY_PUBLIC_URL ??= 'http://localhost:3000';

const submitRecovery = (email) => requestRecovery(new Request('http://localhost/api/auth/recovery/request', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
}));
const submitReset = (token) => resetPassword(new Request('http://localhost/api/auth/recovery/reset', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'NewValidPassword123!' }),
}));
const responseShape = async (response) => ({ status: response.status, body: await response.json() });
const recoveryResponse = { status: 200, body: { ok: true } };

test('guest home links to password recovery', async () => {
  const home = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(home, /<Link href="\/forgot-password">Forgot your password\?<\/Link>/);
});

test('password recovery pages submit to the request and reset handlers', async () => {
  const forgotPassword = await readFile(new URL('../app/forgot-password/page.tsx', import.meta.url), 'utf8');
  const reset = await readFile(new URL('../app/reset/page.tsx', import.meta.url), 'utf8');
  assert.match(forgotPassword, /fetch\('\/api\/auth\/recovery\/request'/);
  assert.match(forgotPassword, /name="email" type="email"/);
  assert.match(reset, /fetch\('\/api\/auth\/recovery\/reset'/);
  assert.match(reset, /useSearchParams\(\)\.get\('token'\)/);
  assert.match(reset, /name="password" type="password"/);
});

test('recovery owner and audit export require a signed-in session', async () => {
  const owner = await setRecoveryOwner(new Request('http://localhost/api/recovery/owner?companyId=00000000-0000-0000-0000-000000000000', { method: 'POST' }));
  assert.equal(owner.status, 401);
  const audit = await exportAudit(new Request('http://localhost/api/reports/export/audit?companyId=00000000-0000-0000-0000-000000000000'));
  assert.equal(audit.status, 401);
});

test('password recovery coalesces concurrent requests and sends only the replacement link', async (t) => {
  requireDatabaseUrl();
  const { sql, companyId, requesterId } = await fixture(t);
  setManagedMailEnv(t);
  const [requester] = await sql`update users set email='recovery-delivery@example.invalid' where id=${requesterId} returning email`;

  const responses = await Promise.all([
    submitRecovery(requester.email),
    submitRecovery(` ${requester.email.toUpperCase()} `),
    submitRecovery(`absent-${requester.email}`),
  ]);
  for (const response of responses) assert.deepEqual(await responseShape(response), recoveryResponse);

  const queued = () => sql`select id, event_key, payload, status from delivery_jobs
    where company_id=${companyId} and event_key like 'password-reset:%'`;
  const jobs = await queued();
  assert.equal(jobs.length, 1);
  const resetUrl = new URL(unseal(jobs[0].payload).actionUrl);
  assert.equal(resetUrl.pathname, '/reset');
  const superseded = resetUrl.searchParams.get('token');
  assert.ok(superseded);
  assert.equal((await sql`select id from recovery_tokens where user_id=${requesterId}`).length, 1);

  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${requesterId}`;
  assert.deepEqual(await responseShape(await submitRecovery(requester.email)), recoveryResponse);
  const replacements = await queued();
  assert.equal(replacements.length, 2);
  assert.equal(replacements.find((job) => job.id === jobs[0].id).status, 'superseded');
  const replacement = replacements.find((job) => job.event_key !== jobs[0].event_key);
  const token = new URL(unseal(replacement.payload).actionUrl).searchParams.get('token');
  assert.ok(token);
  const submissions = [];
  const outcome = await runJobs(async (_url, init) => {
    submissions.push({ method: init.method, key: new Headers(init.headers).get('idempotency-key'), body: JSON.parse(init.body) });
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-accepted' });
  }, companyId);
  assert.deepEqual(outcome, { processed: 1, accepted: 1 });
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].method, 'POST');
  assert.equal(submissions[0].key, replacement.id);
  assert.ok(submissions[0].body.text.includes(unseal(replacement.payload).actionUrl));
  const invalidToken = { status: 400, body: { error: 'Invalid or expired token' } };
  assert.deepEqual(await responseShape(await submitReset(superseded)), invalidToken);
  const resets = await Promise.all([submitReset(token), submitReset(token)]);
  const [success, rejected] = resets.sort((a, b) => a.status - b.status);
  assert.deepEqual(await responseShape(success), recoveryResponse);
  assert.deepEqual(await responseShape(rejected), invalidToken);
  assert.deepEqual(await responseShape(await submitRecovery(requester.email)), recoveryResponse);
  assert.equal((await queued()).length, 2, 'redeeming the grant should not clear the cooldown');
});

test('password recovery shares one queue limit across companies while delivery is paused', async (t) => {
  const { sql, addUser, companyId, otherCompanyId } = await fixture(t);
  const first = await addUser('requester');
  const second = await addUser('requester', otherCompanyId);
  const [{ count }] = await sql`select count(*)::int as count from delivery_jobs
    where kind='password_reset' and event_key like 'password-reset:%' and next_at < '9999-12-31T00:00:00Z'`;
  assert.ok(count < 49);
  await sql`insert into delivery_jobs (company_id, kind, event_key, payload, status, next_at)
    select ${companyId}, 'password_reset', 'password-reset:fixture-' || slot, '', 'pending', now() + interval '1 hour'
    from generate_series(1, ${49 - count}::int) as slots(slot)`;
  await sql`insert into delivery_jobs (company_id, kind, event_key, payload, status, next_at)
    values (${companyId}, 'password_reset', 'password-reset:completed-fixture', '', 'accepted', '9999-12-31T00:00:00Z')`;

  const responses = await Promise.all([submitRecovery(first.email), submitRecovery(second.email)]);
  for (const response of responses) assert.deepEqual(await responseShape(response), recoveryResponse);
  const [{ count: pending }] = await sql`select count(*)::int as count from delivery_jobs
    where kind='password_reset' and event_key like 'password-reset:%' and next_at < '9999-12-31T00:00:00Z'`;
  assert.equal(pending, 50);
  const grants = () => sql`select user_id from recovery_tokens where user_id in (${first.id}, ${second.id})`;
  const admitted = await grants();
  assert.equal(admitted.length, 1);
  const deferred = admitted[0].user_id === first.id ? second : first;
  assert.deepEqual(await responseShape(await submitRecovery(deferred.email)), recoveryResponse);
  assert.deepEqual(await grants(), admitted);

  await sql`update delivery_jobs set status='accepted', next_at='9999-12-31T00:00:00Z'
    where company_id=${companyId} and event_key='password-reset:fixture-1'`;
  assert.deepEqual(await responseShape(await submitRecovery(deferred.email)), recoveryResponse);
  assert.equal((await grants()).length, 2);

  const preserved = admitted[0].user_id === first.id ? first : second;
  const [grant] = await sql`update recovery_tokens set created_at=now()-interval '6 minutes'
    where user_id=${preserved.id} returning id`;
  const [job] = await sql`select payload from delivery_jobs where event_key=${'password-reset:' + grant.id}`;
  assert.deepEqual(await responseShape(await submitRecovery(preserved.email)), recoveryResponse);
  const [originalJob] = await sql`select status from delivery_jobs where event_key=${'password-reset:' + grant.id}`;
  assert.equal(originalJob.status, 'pending');
  assert.equal((await grants()).length, 2);
  const token = new URL(unseal(job.payload).actionUrl).searchParams.get('token');
  assert.deepEqual(await responseShape(await submitReset(token)), recoveryResponse);
});

test('replacing a reset link preserves an existing managed send receipt', async (t) => {
  const { sql, companyId, requesterId } = await fixture(t);
  setManagedMailEnv(t);
  const [{ email }] = await sql`update users set email='recovery-receipt@example.invalid' where id=${requesterId} returning email`;
  assert.deepEqual(await responseShape(await submitRecovery(email)), recoveryResponse);
  const outcome = await runJobs(async () => Response.json({ status: 'queued' }), companyId);
  assert.deepEqual(outcome, { processed: 1, accepted: 0 });
  const [sent] = await sql`select id, status, managed_request, managed_receipt_seen, next_at, attempts
    from delivery_jobs where company_id=${companyId}`;
  assert.ok(sent.managed_request);
  assert.equal(sent.managed_receipt_seen, true);

  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${requesterId}`;
  assert.deepEqual(await responseShape(await submitRecovery(email)), recoveryResponse);
  const [retained] = await sql`select id, status, managed_request, managed_receipt_seen, next_at, attempts
    from delivery_jobs where id=${sent.id}`;
  assert.deepEqual(retained, sent);
  const [{ count }] = await sql`select count(*)::int as count from delivery_jobs where company_id=${companyId}`;
  assert.equal(count, 2);
});

test('aged public reset jobs release admission capacity while retaining receipt reconciliation', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const fresh = await addUser('requester', otherCompanyId);
  const frozenRequest = seal('{}');
  const receiptJobs = await sql`insert into delivery_jobs
    (company_id, kind, event_key, payload, status, next_at, created_at, attempts, managed_request, managed_receipt_seen)
    select ${companyId}, 'password_reset', 'password-reset:' || gen_random_uuid()::text, '', 'uncertain',
      now()+interval '1 hour', now(), 5, ${frozenRequest}, true
    from generate_series(1, 50) returning id`;

  const grants = () => sql`select id from recovery_tokens where user_id=${fresh.id}`;
  assert.deepEqual(await responseShape(await submitRecovery(fresh.email)), recoveryResponse);
  assert.equal((await grants()).length, 0);
  await sql`update delivery_jobs set created_at=now()-interval '3 hours' where company_id=${companyId}`;
  assert.deepEqual(await responseShape(await submitRecovery(fresh.email)), recoveryResponse);
  const [grant] = await grants();
  assert.ok(grant);
  const freshJobs = await sql`select id from delivery_jobs
    where company_id=${otherCompanyId} and event_key=${'password-reset:' + grant.id} and status='pending'`;
  assert.equal(freshJobs.length, 1);
  const unresolved = await sql`select id from delivery_jobs where company_id=${companyId}
    and status='uncertain' and attempts=5 and managed_request=${frozenRequest} and managed_receipt_seen`;
  assert.equal(unresolved.length, receiptJobs.length);

  const [{ id }] = receiptJobs;
  await sql`update delivery_jobs set next_at=now() where id=${id}`;
  const requests = [];
  const outcome = await runJobs(async (url, init) => {
    requests.push([init.method, new URL(url).pathname, init.body]);
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-reconciled' });
  }, companyId);
  assert.deepEqual(requests, [['GET', '/v1/send/' + id, undefined]]);
  assert.deepEqual(outcome, { processed: 1, accepted: 1 });
});

test('password recovery returns its generic response while the account row is locked', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  const requester = await addUser('requester');
  const { response, completedUnderLock } = await sql.begin(async (holder) => {
    await holder`select id from users where id=${requester.id} for update`;
    const response = submitRecovery(requester.email).then(responseShape);
    const completedUnderLock = await Promise.race([response, delay(2000, null, { ref: false })]);
    return { response, completedUnderLock };
  });
  await response;
  assert.deepEqual(completedUnderLock, recoveryResponse);
  assert.equal((await sql`select id from recovery_tokens where user_id=${requester.id}`).length, 0);
  assert.equal((await sql`select id from delivery_jobs where company_id=${companyId}`).length, 0);
});

test('a public request leaves an active administrator recovery link usable', async (t) => {
  const { sql, addUser, companyId } = await fixture(t);
  const owner = await addUser('admin');
  await sql`update companies set owner_email=${owner.email} where id=${companyId}`;
  assert.equal(await requestBreakGlassRecovery(companyId), true);
  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${owner.id}`;
  assert.deepEqual(await responseShape(await submitRecovery(owner.email)), recoveryResponse);
  const jobs = await sql`select event_key, payload from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].event_key, /^break-glass:/);
  const link = new URL(unseal(jobs[0].payload).actionUrl);
  assert.deepEqual(await responseShape(await submitReset(link.searchParams.get('token'))), recoveryResponse);
});
