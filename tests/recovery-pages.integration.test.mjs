import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';
import { newOpaqueToken, tokenDigest } from '../lib/auth/crypto.ts';
import { createSession, getSession } from '../lib/auth/service.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { updatePerson } from '../lib/people/service.ts';
import { POST as acceptInvitation } from '../app/api/auth/invitations/accept/route.ts';
import { POST as requestRecovery } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPassword } from '../app/api/auth/recovery/reset/route.ts';
import { POST as signIn } from '../app/api/auth/sign-in/route.ts';
import { GET as getPeople, POST as people } from '../app/api/people/route.ts';
import { PATCH as patchPerson } from '../app/api/people/[userId]/route.ts';
import { POST as invite } from '../app/api/people/invitations/route.ts';
import { POST as setRecoveryOwner } from '../app/api/recovery/owner/route.ts';
import { GET as exportAudit } from '../app/api/reports/export/audit/route.ts';

process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.RELAY_PUBLIC_URL ??= 'http://localhost:3000';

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

test('imported employees require a current invitation before password recovery', { skip: !process.env.DATABASE_URL }, async (t) => {
  for (const legacy of [false, true]) {
    await t.test(legacy ? 'legacy active placeholder' : 'new pending employee', async (t) => {
      const { sql, companyId, addUser, trackUser } = await fixture(t);
      const admin = await addUser('admin');
      const adminCookie = `relay_session=${await createSession(admin.id)}`;
      const email = `employee-${companyId}@example.test`;
      const name = 'Fictional Employee';
      const password = 'Fictional enrollment password 123!';
      const resetPasswordValue = 'Fictional recovery password 456!';
      const request = (path, body, cookie) => new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
      const peoplePath = `/api/people?companyId=${companyId}`;
      const accept = (token) => acceptInvitation(request('/api/auth/invitations/accept', { token, name, password }));
      const recover = () => requestRecovery(request('/api/auth/recovery/request', { email }));
      const reset = (token) => resetPassword(request('/api/auth/recovery/reset', { token, password: resetPasswordValue }));
      const login = (password) => signIn(request('/api/auth/sign-in', { email, password }));

      const preview = await people(request(peoplePath, {
        type: 'import', idempotencyKey: 'fixture-import',
        csv: `email,name,role,department,site,group\n${email},${name},admin,,,\n`,
      }, adminCookie));
      assert.equal(preview.status, 200);
      const { batch } = await preview.json();
      const applied = await people(request(peoplePath, { type: 'apply_import', batchId: batch.id }, adminCookie));
      assert.equal(applied.status, 200);
      const [employee] = await sql`select u.id, u.active, m.active as member_active from users u
        join memberships m on m.user_id=u.id where u.email=${email} and m.company_id=${companyId}`;
      trackUser(employee.id);
      assert.equal(employee.active, false);
      assert.equal(employee.member_active, false);
      await assert.rejects(() => updatePerson(companyId, admin.id, 'admin', employee.id, { active: true }), /must accept an invitation/);

      if (legacy) {
        await sql`update users set active=true where id=${employee.id}`;
        await sql`update memberships set active=true where user_id=${employee.id} and company_id=${companyId}`;
      }

      const [initialMail] = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='invitation'`;
      const initialInvite = unseal(initialMail.payload);
      const expiredToken = new URL(initialInvite.actionUrl).searchParams.get('token');
      await sql`update invitations set expires_at=now() - interval '1 minute' where id=${initialInvite.invitationId}`;
      const expired = await accept(expiredToken);
      assert.equal(expired.status, 400);
      assert.equal(expired.headers.get('set-cookie'), null);
      const requested = await recover();
      assert.equal(requested.status, 200);
      assert.deepEqual(await requested.json(), { ok: true });
      assert.equal((await sql`select count(*)::int as n from recovery_tokens where user_id=${employee.id}`)[0].n, 0);
      assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and kind='password_reset'`)[0].n, 0);

      // Model a still-current grant issued before the invitation gate existed.
      const outstanding = newOpaqueToken();
      await sql`insert into recovery_tokens (user_id, token_hash, expires_at, password_changed_at)
        select id, ${tokenDigest(outstanding)}, now() + interval '1 hour', password_changed_at from users where id=${employee.id}`;
      assert.equal((await reset(outstanding)).status, 400);
      const denied = await login(resetPasswordValue);
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.get('set-cookie'), null);
      assert.equal((await sql`select count(*)::int as n from sessions where user_id=${employee.id}`)[0].n, 0);

      async function renewInvitation() {
        const renewed = await invite(request(`/api/people/invitations?companyId=${companyId}`, { email, role: 'admin' }, adminCookie));
        assert.equal(renewed.status, 201);
        const { invitation } = await renewed.json();
        const invitations = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='invitation'`;
        const current = invitations.map(({ payload }) => unseal(payload)).find((mail) => mail.invitationId === invitation.id);
        return new URL(current.actionUrl).searchParams.get('token');
      }
      const cancel = () => patchPerson(new Request(`http://localhost/api/people/${employee.id}?companyId=${companyId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ cancelInvitation: true }),
      }), { params: Promise.resolve({ userId: employee.id }) });
      async function directoryEmployee() {
        const response = await getPeople(new Request(`http://localhost${peoplePath}`, { headers: { cookie: adminCookie } }));
        assert.equal(response.status, 200);
        return (await response.json()).people.find(({ id }) => id === employee.id);
      }

      const cancelledToken = await renewInvitation();
      const beforeCancellation = await directoryEmployee();
      assert.equal(beforeCancellation.active, false);
      assert.equal(beforeCancellation.awaitingInvitation, true);
      assert.equal(beforeCancellation.hasCurrentInvitation, true);
      assert.equal((await cancel()).status, 200);
      const afterCancellation = await directoryEmployee();
      assert.equal(afterCancellation.awaitingInvitation, true);
      assert.equal(afterCancellation.hasCurrentInvitation, false);
      const cancelled = await accept(cancelledToken);
      assert.equal(cancelled.status, 400);
      assert.equal(cancelled.headers.get('set-cookie'), null);
      assert.equal((await sql`select count(*)::int as n from sessions where user_id=${employee.id}`)[0].n, 0);

      const accepted = await accept(await renewInvitation());
      assert.equal(accepted.status, 200);
      const cookie = accepted.headers.get('set-cookie');
      assert.ok(cookie);
      const session = await getSession(cookie.split(';')[0].slice('relay_session='.length), companyId);
      assert.equal(session?.user.id, employee.id);
      assert.equal(session.membership.role, 'admin');
      assert.equal((await directoryEmployee()).awaitingInvitation, false);
      assert.equal((await cancel()).status, 409);
      assert.equal((await directoryEmployee()).active, true);
      assert.equal((await reset(outstanding)).status, 400);

      assert.equal((await recover()).status, 200);
      const [recoveryMail] = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
      assert.ok(recoveryMail);
      const recoveryToken = new URL(unseal(recoveryMail.payload).actionUrl).searchParams.get('token');
      assert.equal((await reset(recoveryToken)).status, 200);
      const signedIn = await login(resetPasswordValue);
      assert.equal(signedIn.status, 200);
      assert.ok(signedIn.headers.get('set-cookie'));
    });
  }
});
