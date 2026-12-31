import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { getSql } from '../db/client.ts';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { createSession, getSession, requestBreakGlassRecovery } from '../lib/auth/service.ts';
import { deliveryJobDoneAt, seal, unseal } from '../lib/jobs/queue.ts';
import { runJobs } from '../lib/jobs/worker.ts';
import { setManagedMailEnv } from './managed-mail-fixture.mjs';
import { POST as requestRecovery } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPassword } from '../app/api/auth/recovery/reset/route.ts';
import { POST as setRecoveryOwner } from '../app/api/recovery/owner/route.ts';
import { GET as exportAudit } from '../app/api/reports/export/audit/route.ts';

process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.RELAY_PUBLIC_URL ??= 'http://localhost:3000';

const acceptedRequest = { status: 200, body: { ok: true } };

function within(result, description) {
  return Promise.race([result, delay(4000, undefined, { ref: false }).then(() => assert.fail(description))]);
}

async function submitRecovery(email) {
  const response = await requestRecovery(new Request('http://localhost/api/auth/recovery/request', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
  }));
  return { status: response.status, body: await response.json() };
}

function submitReset(job) {
  const token = new URL(unseal(job.payload).actionUrl).searchParams.get('token');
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

test('public recovery coalesces requests and retires a superseded unsent link', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const recipient = await addUser('requester');
  const email = recipient.email.replace(/\.test$/, '.invalid');
  await sql`update users set email=${email} where id=${recipient.id}`;
  const nonmember = await addUser('requester');
  await sql`delete from memberships where user_id=${nonmember.id}`;
  const responses = await Promise.all([
    submitRecovery(email), submitRecovery(` ${email.toUpperCase()} `),
    submitRecovery('unknown@example.invalid'), submitRecovery(nonmember.email),
  ]);
  assert.deepEqual(responses, Array(4).fill(acceptedRequest));

  const jobs = () => sql`select id, payload, status from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
  const initialJobs = await jobs();
  assert.equal(initialJobs.length, 1);
  const [original] = initialJobs;
  assert.equal((await sql`select id from recovery_tokens where user_id=${recipient.id}`).length, 1);
  assert.equal((await sql`select id from recovery_tokens where user_id=${nonmember.id}`).length, 0);

  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${recipient.id}`;
  assert.deepEqual(await submitRecovery(email), acceptedRequest);
  const replacement = (await jobs()).find((job) => job.id !== original.id);
  assert.ok(replacement);
  assert.equal((await submitReset(original)).status, 400);

  const sends = [];
  const delivery = await runJobs(async (_url, init) => {
    sends.push([init.method, new Headers(init.headers).get('idempotency-key')]);
    return Response.json({ status: 'accepted', provider_message_id: 'fixture-accepted' });
  }, companyId);
  assert.deepEqual(sends, [['POST', replacement.id]]);
  assert.deepEqual(delivery, { processed: 2, accepted: 1 });
  assert.equal((await jobs()).find((job) => job.id === original.id).status, 'expired');
  assert.equal((await submitReset(replacement)).status, 200);
  assert.deepEqual(await submitRecovery(email), acceptedRequest);
  assert.equal((await jobs()).length, 2);
});

test('public recovery bounds admission before checking out a database connection', async (t) => {
  const { sql, companyId, userId, addUser } = await fixture(t);
  const first = await addUser('requester');
  const second = await addUser('requester');
  const deferred = await addUser('requester');
  const session = await createSession(userId);
  const pool = getSql();
  const connect = pool.connect.bind(pool);
  const checkoutGate = Promise.withResolvers();
  const slotsReserved = Promise.withResolvers();
  let held = 0;
  const checkouts = t.mock.method(pool, 'connect', (...args) => {
    if (args.length === 0 && held < 2) {
      held++;
      if (held === 2) slotsReserved.resolve();
      return checkoutGate.promise.then(() => connect());
    }
    return connect(...args);
  });

  const admitted = Promise.all([submitRecovery(first.email), submitRecovery(second.email)]);
  try {
    await within(slotsReserved.promise, 'Both admitted requests must reach checkout');
    assert.deepEqual(await within(submitRecovery(deferred.email), 'An excess request must return promptly'), acceptedRequest);
    assert.equal(checkouts.mock.callCount(), 2, 'An excess request must return before checkout');
    assert.equal(pool.waitingCount, 0);
    assert.equal((await within(getSession(session, companyId), 'An unrelated authenticated read must complete')).publicUser.id, userId);
  } finally {
    checkoutGate.resolve();
    await admitted;
  }
  assert.deepEqual(await admitted, [acceptedRequest, acceptedRequest]);
  assert.equal((await sql`select id from recovery_tokens where user_id = ${deferred.id}`).length, 0);
  assert.deepEqual(await submitRecovery(deferred.email), acceptedRequest);
  assert.equal((await sql`select id from recovery_tokens where user_id = ${deferred.id}`).length, 1);
  assert.equal((await sql`select id from delivery_jobs where company_id = ${companyId} and kind = 'password_reset'`).length, 3);
});

test('public recovery returns uniformly when queue admission is locked', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  const recipient = await addUser('requester');
  const jobs = () => sql`select id from delivery_jobs where company_id = ${companyId} and kind = 'password_reset'`;
  let pending;
  try {
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('relay-public-password-reset'))`;
      pending = submitRecovery(recipient.email);
      assert.deepEqual(await within(pending, 'The request must return while queue admission is locked'), acceptedRequest);
      assert.equal((await jobs()).length, 0);
      assert.equal((await sql`select id from recovery_tokens where user_id = ${recipient.id}`).length, 0);
    });
  } finally {
    await pending;
  }

  assert.deepEqual(await submitRecovery(recipient.email), acceptedRequest);
  assert.equal((await jobs()).length, 1);
});

test('public recovery releases a deployment slot after bounded receipt reconciliation', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  setManagedMailEnv(t);
  const agedOwner = await addUser('requester', otherCompanyId);
  assert.deepEqual(await submitRecovery(agedOwner.email), acceptedRequest);
  const frozenRequest = seal('{}');
  const [aged] = await sql`update delivery_jobs
    set status='retry', attempts=1, managed_request=${frozenRequest},
      created_at=date_trunc('milliseconds', now())-interval '2 hours 20 minutes'
    where company_id=${otherCompanyId} and kind='password_reset'
    returning id, created_at + interval '2 hours 30 minutes' as deadline`;
  assert.ok(aged);
  await sql`update recovery_tokens set expires_at=now()-interval '5 minutes' where user_id=${agedOwner.id}`;

  const scheduledCount = async () => (await sql`select count(*)::int as count from delivery_jobs
    where kind='password_reset' and event_key like 'password-reset:%' and next_at < ${deliveryJobDoneAt}`)[0].count;
  const scheduled = await scheduledCount();
  assert.ok(scheduled >= 1 && scheduled <= 49);
  await sql`insert into delivery_jobs (company_id, kind, event_key, payload, next_at)
    select ${companyId}, 'password_reset', 'password-reset:' || gen_random_uuid()::text, '', now()+interval '1 hour'
    from generate_series(1, ${49 - scheduled}::int)`;

  const first = await addUser('requester');
  const second = await addUser('requester', otherCompanyId);
  assert.deepEqual(await Promise.all([submitRecovery(first.email), submitRecovery(second.email)]),
    [acceptedRequest, acceptedRequest]);
  const admittedUsers = async () => Array.from(
    await sql`select user_id from recovery_tokens where user_id in (${first.id}, ${second.id})`,
    ({ user_id }) => user_id,
  );
  const admitted = await admittedUsers();
  assert.equal(admitted.length, 1);
  const deferred = admitted[0] === first.id ? second : first;
  assert.equal(await scheduledCount(), 50);
  // Keep the admitted candidate's job scheduled while the worker checks the aged job.
  await sql`update delivery_jobs set next_at=now()+interval '1 hour'
    where company_id=${otherCompanyId} and id<>${aged.id}`;

  const receiptReads = [];
  const transport = async (url, init) => {
    receiptReads.push([init.method, new URL(url).pathname, init.body]);
    return receiptReads.length === 1 ? new Response(null, { status: 404 }) : Response.json({ status: 'uncertain' });
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await sql`update delivery_jobs set next_at=now() where id=${aged.id}`;
    assert.deepEqual(await runJobs(transport, otherCompanyId), { processed: 1, accepted: 0 });
    assert.deepEqual(await submitRecovery(deferred.email), acceptedRequest);
    assert.deepEqual(await admittedUsers(), admitted);
    assert.equal(await scheduledCount(), 50);
  }
  assert.deepEqual(receiptReads, Array(2).fill(['GET', `/v1/send/${aged.id}`, undefined]));
  const [scheduledReceipt] = await sql`select next_at from delivery_jobs where id=${aged.id}`;
  assert.deepEqual(scheduledReceipt.next_at, aged.deadline);

  await sql`update delivery_jobs set created_at=now()-interval '3 hours', next_at=now() where id=${aged.id}`;
  assert.deepEqual(await runJobs(transport, otherCompanyId), { processed: 1, accepted: 0 });
  assert.equal(receiptReads.length, 2);
  const [retired] = await sql`select status, next_at, managed_request, managed_receipt_seen from delivery_jobs where id=${aged.id}`;
  assert.deepEqual({ ...retired }, {
    status: 'uncertain', next_at: deliveryJobDoneAt, managed_request: frozenRequest, managed_receipt_seen: true,
  });
  assert.equal((await sql`select id from delivery_attempts where job_id=${aged.id}`).length, 3);
  assert.equal(await scheduledCount(), 49);
  assert.deepEqual(await submitRecovery(deferred.email), acceptedRequest);
  assert.deepEqual((await admittedUsers()).sort(), [first.id, second.id].sort());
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
  assert.equal((await submitReset(jobs[0])).status, 200);
});

after(async () => { if (process.env.DATABASE_URL) await getSql().end(); });
