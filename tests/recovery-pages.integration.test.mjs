import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { unseal } from '../lib/jobs/queue.ts';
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

test('password recovery coalesces concurrent requests and expires the superseded link', async (t) => {
  requireDatabaseUrl();
  const { sql, companyId, requesterId } = await fixture(t);
  const [requester] = await sql`select email from users where id=${requesterId}`;

  const responses = await Promise.all([
    submitRecovery(requester.email),
    submitRecovery(` ${requester.email.toUpperCase()} `),
    submitRecovery(`absent-${requester.email}`),
  ]);
  for (const response of responses) assert.deepEqual(await responseShape(response), recoveryResponse);

  const queued = () => sql`select event_key, payload from delivery_jobs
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
  const replacement = replacements.find((job) => job.event_key !== jobs[0].event_key);
  const token = new URL(unseal(replacement.payload).actionUrl).searchParams.get('token');
  assert.ok(token);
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
