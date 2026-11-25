import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { unseal } from '../lib/jobs/queue.ts';
import { POST as requestRecovery } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPassword } from '../app/api/auth/recovery/reset/route.ts';

process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.RELAY_PUBLIC_URL ??= 'http://localhost:3000';

test('guest home links to password recovery', async () => {
  const home = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(home, /<Link href="\/forgot-password">Forgot your password\?<\/Link>/);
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
  const resetUrl = new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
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
