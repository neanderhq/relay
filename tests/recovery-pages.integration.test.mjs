import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { setManagedMailEnv } from './managed-mail-fixture.mjs';
import { requestBreakGlassRecovery } from '../lib/auth/service.ts';
import { deliveryJobDoneAt, seal, unseal } from '../lib/jobs/queue.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { POST as requestRecovery } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPassword } from '../app/api/auth/recovery/reset/route.ts';
import { POST as setRecoveryOwner } from '../app/api/recovery/owner/route.ts';
import { GET as exportAudit } from '../app/api/reports/export/audit/route.ts';

process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.RELAY_PUBLIC_URL ??= 'http://localhost:3000';

async function submitRecovery(email) {
  const response = await requestRecovery(new Request('http://localhost/api/auth/recovery/request', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
  }));
  return { status: response.status, body: await response.json() };
}

const acceptedRequest = { status: 200, body: { ok: true } };
const resetToken = (job) => new URL(unseal(job.payload).actionUrl).searchParams.get('token');

function submitReset(token) {
  assert.ok(token);
  return resetPassword(new Request('http://localhost/api/auth/recovery/reset', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, password: 'NewValidPassword123!' }),
  }));
}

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

test('password recovery request handler issues a usable token accepted by reset handler', { skip: !process.env.DATABASE_URL }, async (t) => {
  requireDatabaseUrl();
  const { sql, requesterId } = await fixture(t);
  const [requester] = await sql`select email from users where id=${requesterId}`;

  const requested = await requestRecovery(new Request('http://localhost/api/auth/recovery/request', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: requester.email }),
  }));
  assert.equal(requested.status, 200);
  assert.deepEqual(await requested.json(), { ok: true });

  const [job] = await sql`select payload from delivery_jobs where event_key like 'password-reset:%' order by created_at desc limit 1`;
  assert.ok(job, 'request handler should queue a reset email');
  const message = unseal(job.payload);
  const resetUrl = new URL(message.actionUrl);
  assert.equal(resetUrl.pathname, '/reset');
  const token = resetUrl.searchParams.get('token');
  assert.ok(token, 'queued reset link should contain an opaque token');

  const reset = await resetPassword(new Request('http://localhost/api/auth/recovery/reset', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'NewValidPassword123!' }),
  }));
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ok: true });

  const repeated = await resetPassword(new Request('http://localhost/api/auth/recovery/reset', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'AnotherValidPassword123!' }),
  }));
  assert.equal(repeated.status, 400);
  assert.deepEqual(await repeated.json(), { error: 'Invalid or expired token' });
});

test('public recovery coalesces concurrent requests and only sends a usable replacement', async (t) => {
  const { sql, companyId, requesterId } = await fixture(t);
  setManagedMailEnv(t);
  const [{ email }] = await sql`update users set email='recovery-delivery@example.invalid' where id=${requesterId} returning email`;
  const results = await Promise.all([
    submitRecovery(email), submitRecovery(` ${email.toUpperCase()} `), submitRecovery('unknown@example.invalid'),
  ]);
  assert.deepEqual(results, [acceptedRequest, acceptedRequest, acceptedRequest]);
  const jobs = () => sql`select id, payload, status from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
  const [original, duplicate] = await jobs();
  assert.ok(original);
  assert.equal(duplicate, undefined);
  assert.equal((await sql`select id from recovery_tokens where user_id=${requesterId}`).length, 1);

  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${requesterId}`;
  assert.deepEqual(await submitRecovery(email), acceptedRequest);
  const replacement = (await jobs()).find((job) => job.id !== original.id);
  assert.ok(replacement);
  assert.equal((await submitReset(resetToken(original))).status, 400);

  const submitted = [];
  const delivery = await runJobs(async (_url, init) => {
    submitted.push([init.method, new Headers(init.headers).get('idempotency-key')]);
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-accepted' });
  }, companyId);
  assert.deepEqual(submitted, [['POST', replacement.id]]);
  assert.deepEqual(delivery, { processed: 2, accepted: 1 });
  assert.equal((await jobs()).find((job) => job.id === original.id).status, 'expired');

  const resets = await Promise.all([submitReset(resetToken(replacement)), submitReset(resetToken(replacement))]);
  assert.deepEqual(resets.map(({ status }) => status).sort(), [200, 400]);
  assert.deepEqual(await submitRecovery(email), acceptedRequest);
  assert.equal((await jobs()).length, 2);
});

test('aged public recovery work holds capacity until bounded receipt reconciliation finishes', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  const agedWorkspace = await fixture(t);
  const agedOwner = await agedWorkspace.addUser('requester');
  setManagedMailEnv(t);
  assert.deepEqual(await submitRecovery(agedOwner.email), acceptedRequest);
  const frozenRequest = seal('{}');
  const [aged] = await sql`update delivery_jobs
    set status='retry', attempts=1, managed_request=${frozenRequest},
      created_at=date_trunc('milliseconds', now())-interval '2 hours 20 minutes'
    where company_id=${agedWorkspace.companyId} and kind='password_reset'
    returning id, created_at + interval '2 hours 30 minutes' as deadline`;
  assert.ok(aged);
  await sql`update recovery_tokens set expires_at=now()-interval '5 minutes' where user_id=${agedOwner.id}`;

  const scheduledCount = async () => (await sql`select count(*)::int as count from delivery_jobs
    where kind='password_reset' and event_key like 'password-reset:%' and next_at < ${deliveryJobDoneAt}`)[0].count;
  const scheduled = await scheduledCount();
  assert.ok(scheduled >= 1 && scheduled < 49);
  await sql`insert into delivery_jobs (company_id, kind, event_key, payload, next_at)
    select ${companyId}, 'password_reset', 'password-reset:' || gen_random_uuid()::text, '', now()+interval '1 hour'
    from generate_series(1, ${49 - scheduled}::int)`;

  const first = await addUser('requester');
  const second = await addUser('requester', otherCompanyId);
  assert.deepEqual(await Promise.all([submitRecovery(first.email), submitRecovery(second.email)]),
    [acceptedRequest, acceptedRequest]);
  const grants = () => sql`select user_id from recovery_tokens where user_id in (${first.id}, ${second.id})`;
  const [admitted, extra] = await grants();
  assert.ok(admitted);
  assert.equal(extra, undefined);
  const deferred = admitted.user_id === first.id ? second : first;
  assert.equal(await scheduledCount(), 50);

  const requests = [];
  const transport = async (url, init) => {
    requests.push([init.method, new URL(url).pathname, init.body]);
    return requests.length === 1 ? new Response(null, { status: 404 }) : Response.json({ status: 'uncertain' });
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await sql`update delivery_jobs set next_at=now() where id=${aged.id}`;
    assert.deepEqual(await runJobs(transport, agedWorkspace.companyId), { processed: 1, accepted: 0 });
    assert.deepEqual(await submitRecovery(deferred.email), acceptedRequest);
    assert.deepEqual(await grants(), [admitted]);
    assert.equal(await scheduledCount(), 50);
  }
  assert.deepEqual(requests, Array.from({ length: 2 }, () => ['GET', `/v1/send/${aged.id}`, undefined]));
  const [scheduledReceipt] = await sql`select next_at from delivery_jobs where id=${aged.id}`;
  assert.deepEqual(scheduledReceipt.next_at, aged.deadline, 'the next receipt check must stop at the stored job deadline');

  await sql`update delivery_jobs set created_at=now()-interval '3 hours', next_at=now() where id=${aged.id}`;
  assert.deepEqual(await runJobs(transport, agedWorkspace.companyId), { processed: 1, accepted: 0 });
  assert.equal(requests.length, 2);
  const [retired] = await sql`select status, next_at, managed_request, managed_receipt_seen from delivery_jobs where id=${aged.id}`;
  assert.deepEqual(retired, {
    status: 'uncertain', next_at: deliveryJobDoneAt, managed_request: frozenRequest, managed_receipt_seen: true,
  });
  assert.equal((await sql`select id from delivery_attempts where job_id=${aged.id}`).length, 3);
  assert.equal(await scheduledCount(), 49);
  assert.deepEqual(await submitRecovery(deferred.email), acceptedRequest);
  assert.equal((await grants()).length, 2);
  assert.equal(await scheduledCount(), 50);
});

test('public recovery preserves a live administrator break-glass grant', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  const owner = await addUser('admin');
  await sql`update companies set owner_email=${owner.email} where id=${companyId}`;
  assert.equal(await requestBreakGlassRecovery(companyId), true);
  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${owner.id}`;
  assert.deepEqual(await submitRecovery(owner.email), acceptedRequest);
  const jobs = await sql`select event_key, payload from delivery_jobs where company_id=${companyId}`;
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].event_key, /^break-glass:/);
  assert.equal((await submitReset(resetToken(jobs[0]))).status, 200);
});
