import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import pg from 'pg';
import postgres from 'postgres';
import { getSql } from '../db/client.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { managedIdentity } from '../lib/auth/managed-identity.ts';
import { createFirstCompany } from '../lib/auth/setup.ts';
import { acceptInvitation, createSession, getSession, requestBreakGlassRecovery, requestRecovery, resetPassword, revokeSession, signIn } from '../lib/auth/service.ts';
import { updatePerson } from '../lib/people/service.ts';
import { seedTemplate } from '../scripts/seed-template.mjs';
import { companyId, people } from '../scripts/template-fixtures.mjs';
import { unseal } from '../lib/jobs/queue.ts';
import { project, publisherFixture, publisherLink } from './publisher-fixture.mjs';
import { requestPublisherLink } from '../lib/auth/publisher.ts';
import { POST as peopleRoute } from '../app/api/people/route.ts';
import { POST as acceptRoute } from '../app/api/auth/invitations/accept/route.ts';
import { POST as recoveryRoute } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetRoute } from '../app/api/auth/recovery/reset/route.ts';
import { POST as signInRoute } from '../app/api/auth/sign-in/route.ts';

const emulator = process.env.RELAY_IDENTITY_TEST_EMULATOR_HOST;
const password = 'Fictional Relay identity password phrase';
const nextPassword = 'Fictional Relay identity recovery phrase';
const seedPassword = 'Fictional Relay generated owner credential';
const tenantIds = [];
let admin, database, sql, firebase;

after(async () => {
  if (sql) {
    await sql.end();
    await getSql().end();
  }
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.end();
  }
  if (firebase) {
    const manager = getAuth(firebase).tenantManager();
    for (const id of tenantIds) await manager.deleteTenant(id);
    await deleteApp(firebase);
  }
});

test('native identity retains Relay IDs, invitation claims and scoped recovery', { skip: !emulator }, async (t) => {
  assert.match(emulator, /^127\.0\.0\.1:\d{1,5}$/, 'Use the disposable official Firebase Auth emulator');
  const connection = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname), 'Use a disposable loopback database');
  database = 'relay_identity_' + randomUUID().replaceAll('-', '');
  connection.pathname = '/postgres';
  admin = new pg.Client({ connectionString: connection.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}"`);
  connection.pathname = '/' + database;
  process.env.DATABASE_URL = connection.href;
  process.env.RELAY_QUEUE_SECRET = 'isolated-relay-identity-fixture-with-no-external-credentials';
  process.env.RELAY_PUBLIC_URL = 'https://relay.example.invalid';
  assert.throws(() => managedIdentity(), /temporarily unavailable/);
  process.env.RELAY_PUBLIC_URL = 'http://127.0.0.1:3000';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = emulator;
  process.env.NEANDER_AUTH_PROJECT_ID = project;
  process.env.NEANDER_AUTH_API_KEY = 'relay-emulator-public-key';
  process.env.NEANDER_AUTH_PROVIDERS = 'password';
  const migration = spawnSync(process.execPath, ['scripts/migrate.mjs'], { stdio: 'inherit' });
  assert.equal(migration.status, 0);
  sql = postgres(connection.href);

  firebase = initializeApp({ projectId: project }, 'relay-identity-test-admin');
  const manager = getAuth(firebase).tenantManager();
  for (const displayName of ['Relay first company', 'Relay other tenant']) {
    const { tenantId } = await manager.createTenant({ displayName, emailSignInConfig: { enabled: true, passwordRequired: false } });
    tenantIds.push(tenantId);
  }
  const [tenantId, otherTenantId] = tenantIds;
  process.env.NEANDER_AUTH_TENANT_ID = tenantId;
  const native = manager.authForTenant(tenantId);
  const other = manager.authForTenant(otherTenantId);
  const ownerEmail = 'morgan@example.invalid';
  const publisher = await publisherFixture(ownerEmail);
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = publisher.url;
  t.after(()=>publisher.close());
  await requestPublisherLink(ownerEmail,process.env.RELAY_PUBLIC_URL);
  const code=(await publisherLink(ownerEmail)).oobCode;
  const owner = await createFirstCompany({ companyName: 'Copper Vale', timezone: 'UTC', adminName: 'Morgan', email: ownerEmail, password, code });
  assert.equal(owner.user.passwordHash, 'managed');
  assert.equal((await getSession(owner.token, owner.company.id)).publicUser.id, owner.user.id);
  assert.equal((await native.getUserByEmail(ownerEmail)).uid, owner.user.managedIdentity.split('/').at(-1));
  await other.createUser({ email: ownerEmail, password: nextPassword, displayName: 'Other Tenant' });
  assert.equal(await signIn(ownerEmail, nextPassword), null);
  assert.equal((await signIn(ownerEmail, password)).user.id, owner.user.id);

  async function invite(company, email, role, inviter = owner.user.id) {
    const value = randomUUID();
    await sql`insert into invitations(company_id,email,role,token_hash,expires_at,invited_by) values
      (${company},${email},${role},${tokenDigest(value)},now()+interval '1 hour',${inviter})`;
    return value;
  }

  await t.test('an imported employee enrolls with a current invitation before managed recovery', async () => {
    const company = owner.company.id;
    const email = 'imported@example.invalid';
    const name = 'Imported employee';
    const peoplePath = `/api/people?companyId=${company}`;
    async function post(handler, path, body, cookie) {
      return handler(new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      }));
    }
    const cookie = `relay_session=${owner.token}`;
    const preview = await post(peopleRoute, peoplePath, {
      type: 'import', idempotencyKey: 'managed-identity-import',
      csv: `email,name,role,department,site,group\n${email},${name},admin,,,\n`,
    }, cookie);
    assert.equal(preview.status, 200);
    const { batch } = await preview.json();
    assert.equal((await post(peopleRoute, peoplePath, { type: 'apply_import', batchId: batch.id }, cookie)).status, 200);
    const [employee] = await sql`select u.id, u.active, m.active as member_active, u.managed_identity
      from users u join memberships m on m.user_id=u.id where u.email=${email} and m.company_id=${company}`;
    assert.equal(employee.active, false);
    assert.equal(employee.member_active, false);
    assert.equal(employee.managed_identity, null);

    const [initialMail] = await sql`select payload from delivery_jobs where company_id=${company} and kind='invitation'`;
    const initialInvite = unseal(initialMail.payload);
    await sql`update invitations set expires_at=now() - interval '1 minute' where id=${initialInvite.invitationId}`;
    const accept = (token) => post(acceptRoute, '/api/auth/invitations/accept', { token, name, password });
    const recover = () => post(recoveryRoute, '/api/auth/recovery/request', { email });
    const reset = (token) => post(resetRoute, '/api/auth/recovery/reset', { token, password: nextPassword });
    const login = () => post(signInRoute, '/api/auth/sign-in', { email, password: nextPassword });
    const expired = await accept(new URL(initialInvite.actionUrl).searchParams.get('token'));
    assert.equal(expired.status, 400);
    assert.equal(expired.headers.get('set-cookie'), null);

    // Model a legacy placeholder to exercise the pending marker with both active flags set.
    await sql`update users set active=true where id=${employee.id}`;
    await sql`update memberships set active=true where company_id=${company} and user_id=${employee.id}`;
    const requested = await recover();
    assert.equal(requested.status, 200);
    assert.deepEqual(await requested.json(), { ok: true });
    assert.equal((await sql`select count(*)::int as n from recovery_tokens where user_id=${employee.id}`)[0].n, 0);
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${company} and kind='password_reset'`)[0].n, 0);
    const outstanding = randomUUID();
    await sql`insert into recovery_tokens(user_id,token_hash,expires_at,password_changed_at)
      select id,${tokenDigest(outstanding)},now()+interval '1 hour',password_changed_at from users where id=${employee.id}`;
    const deniedReset = await reset(outstanding);
    assert.equal(deniedReset.status, 400);
    assert.equal(deniedReset.headers.get('set-cookie'), null);
    const deniedLogin = await login();
    assert.equal(deniedLogin.status, 401);
    assert.equal(deniedLogin.headers.get('set-cookie'), null);
    assert.equal((await sql`select count(*)::int as n from sessions where user_id=${employee.id}`)[0].n, 0);
    assert.equal((await sql`select managed_identity from users where id=${employee.id}`)[0].managed_identity, null);
    await assert.rejects(() => native.getUserByEmail(email), { code: 'auth/user-not-found' });

    const accepted = await accept(await invite(company, email, 'admin'));
    assert.equal(accepted.status, 200);
    async function assertEmployeeSession(response) {
      const sessionToken = /relay_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
      assert.ok(sessionToken);
      const session = await getSession(decodeURIComponent(sessionToken), company);
      assert.equal(session?.user.id, employee.id);
      assert.equal(session.membership.role, 'admin');
    }
    await assertEmployeeSession(accepted);
    const [linked] = await sql`select managed_identity from users where id=${employee.id}`;
    assert.equal(linked.managed_identity.split('/').at(-1), (await native.getUserByEmail(email)).uid);
    assert.equal((await reset(outstanding)).status, 400);

    assert.equal((await recover()).status, 200);
    const [mail] = await sql`select payload from delivery_jobs where company_id=${company} and kind='password_reset'`;
    const recoveryToken = new URL(unseal(mail.payload).actionUrl).searchParams.get('token');
    assert.equal((await reset(recoveryToken)).status, 200);
    assert.equal(await signIn(email, password), null);
    const signedIn = await login();
    assert.equal(signedIn.status, 200);
    await assertEmployeeSession(signedIn);
  });

  const conflictingEmail = 'unrelated@example.invalid';
  await native.createUser({ email: conflictingEmail, password, displayName: 'Independent identity' });
  const conflicting = await invite(owner.company.id, conflictingEmail, 'requester');
  await assert.rejects(acceptInvitation(conflicting, 'Independent identity', password), /could not be linked safely/);
  assert.equal((await sql`select count(*)::int as total from users where email=${conflictingEmail}`)[0].total, 0);
  assert.equal((await sql`select used_at from invitations where token_hash=${tokenDigest(conflicting)}`)[0].used_at, null);

  const employeeEmail = 'jamie@example.invalid';
  const token = await invite(owner.company.id, employeeEmail, 'requester');
  const joined = await acceptInvitation(token, 'Jamie', password);
  const employeeId = (await getSession(joined.token, owner.company.id)).publicUser.id;
  assert.equal(await acceptInvitation(token, 'Jamie', nextPassword), null);
  const [second] = await sql`insert into companies(name,slug) values('Second company','second-company') returning id`;
  const secondInvite = await invite(second.id, employeeEmail, 'approver');
  await assert.rejects(acceptInvitation(secondInvite, 'Jamie', nextPassword), /existing Relay password/);
  const otherMembership = await acceptInvitation(secondInvite, 'Jamie', password);
  assert.equal((await getSession(otherMembership.token, second.id)).publicUser.id, employeeId);
  assert.equal((await getSession(otherMembership.token, second.id)).membership.role, 'approver');
  await updatePerson(owner.company.id, owner.user.id, 'admin', employeeId, { active: false });
  assert.equal(await getSession(joined.token, owner.company.id), null);
  assert.equal((await getSession(joined.token, second.id)).publicUser.id, employeeId);

  const recovery = await requestRecovery(employeeEmail);
  assert.equal(await resetPassword(recovery, nextPassword), true);
  assert.equal(await resetPassword(recovery, password), false);
  assert.equal(await getSession(otherMembership.token, second.id), null);
  assert.equal(await signIn(employeeEmail, password), null);
  const relogin = await signIn(employeeEmail, nextPassword);
  assert.equal(relogin.user.id, employeeId);
  await revokeSession(relogin.token);
  assert.equal(await getSession(relogin.token), null);

  // Provisioned tenant changes cannot silently move an already-linked profile.
  process.env.NEANDER_AUTH_TENANT_ID = otherTenantId;
  assert.equal(await getSession(owner.token), null);
  await assert.rejects(signIn(ownerEmail, nextPassword), /could not be linked safely/);
  process.env.NEANDER_AUTH_TENANT_ID = tenantId;

  // Relay's existing owner mailbox, audit and reactivation semantics still apply.
  assert.equal(await requestBreakGlassRecovery(owner.company.id), true);
  assert.equal(await getSession(owner.token, owner.company.id), null);
  const [delivery] = await sql`select payload from delivery_jobs where event_key like 'break-glass:%' limit 1`;
  const resetLink = new URL(unseal(delivery.payload).actionUrl);
  await sql`update users set active=false where id=${owner.user.id}`;
  await sql`update memberships set active=false where company_id=${owner.company.id} and user_id=${owner.user.id}`;
  assert.equal(await resetPassword(resetLink.searchParams.get('token'), nextPassword), true);
  assert.equal((await signIn(ownerEmail, nextPassword)).user.role, 'admin');

  // The shipped demo and pre-cutover accounts enroll through their old passwords once.
  await sql`delete from companies`;
  await sql`delete from users`;
  assert.equal(await seedTemplate(sql, seedPassword), 'initialized');
  const demo = people[0];
  const previous = await createSession(demo.id);
  assert.equal(await signIn(demo.email, password), null);
  assert.equal((await signIn(demo.email, seedPassword)).user.id, demo.id);
  assert.equal((await getSession(previous, companyId)).publicUser.id, demo.id);
  const [updated] = await sql`select id,password_hash,managed_identity from users where id=${demo.id}`;
  assert.equal(updated.password_hash, 'managed');
  assert.equal(updated.managed_identity.split('/').at(-1), (await native.getUserByEmail(demo.email)).uid);
  assert.equal(await seedTemplate(sql, seedPassword), 'already_initialized');
  assert.equal((await sql`select id,password_hash,managed_identity from users where id=${demo.id}`)[0].managed_identity, updated.managed_identity);
});
