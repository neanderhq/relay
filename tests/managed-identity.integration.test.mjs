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
import { GET as listPeopleRoute, POST as peopleRoute } from '../app/api/people/route.ts';
import { PATCH as updatePersonRoute } from '../app/api/people/[userId]/route.ts';
import { POST as recoveryRoute } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetRoute } from '../app/api/auth/recovery/reset/route.ts';
import { POST as breakGlassRoute } from '../app/api/auth/recovery/break-glass/route.ts';
import { POST as acceptRoute } from '../app/api/auth/invitations/accept/route.ts';
import { POST as signInRoute } from '../app/api/auth/sign-in/route.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
import { createTicket } from '../lib/tickets/service.ts';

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

  await t.test('CSV memberships require current invitations before enrollment or recovery', async () => {
    const company = owner.company.id;
    const email = 'imported-admin@example.invalid';
    const headers = { 'content-type': 'application/json', cookie: `relay_session=${owner.token}` };
    const request = (path, body, method = 'POST') => new Request(new URL(path, process.env.RELAY_PUBLIC_URL), {
      method, headers, body: JSON.stringify(body),
    });
    const peoplePath = `/api/people?companyId=${company}`;
    const preview = await peopleRoute(request(peoplePath, {
      type: 'import', idempotencyKey: randomUUID(),
      csv: `email,name,role,department,site,group\n${email},Imported Admin,admin,,,\n`,
    }));
    assert.equal(preview.status, 200);
    const { batch } = await preview.json();
    const applied = await peopleRoute(request(peoplePath, { type: 'apply_import', batchId: batch.id }));
    assert.equal(applied.status, 200);
    const [employee] = await sql`select id, password_hash, password_changed_at from users where email=${email}`;
    const membership = async () => (await sql`select active, awaiting_invitation, role from memberships where user_id=${employee.id} and company_id=${company}`)[0];
    const pending = { active: false, awaiting_invitation: true, role: 'admin' };
    assert.deepEqual(await membership(), pending);

    const listed = await listPeopleRoute(request(peoplePath, undefined, 'GET'));
    assert.equal(listed.status, 200);
    const directory = await listed.json();
    assert.equal(directory.people.find((person) => person.id === employee.id)?.awaitingInvitation, true);
    const patchPerson = (body) => updatePersonRoute(request(`/api/people/${employee.id}?companyId=${company}`, body, 'PATCH'), {
      params: Promise.resolve({ userId: employee.id }),
    });
    assert.equal((await patchPerson({ active: true })).status, 400);
    // Model an assignment retained from before the pending-membership migration.
    const ticket = await createTicket(company, owner.user.id, 'admin', { type: 'incident', subject: 'Fixture handoff', description: 'Open work', impact: 2, urgency: 2 });
    await sql`update tickets set assignee_id=${employee.id} where id=${ticket.id}`;
    assert.equal((await patchPerson({ reassignPending: true, reassignTo: owner.user.id })).status, 200);
    assert.equal((await sql`select assignee_id from tickets where id=${ticket.id}`)[0].assignee_id, owner.user.id);
    assert.deepEqual(await membership(), pending);

    const [expired] = await sql`update invitations set expires_at=now()-interval '1 hour' where company_id=${company} and email=${email} returning id, used_at`;
    assert.equal(expired.used_at, null, 'reassignment preserves the invitation grant');
    const mailFor = async (id) => {
      const jobs = await sql`select payload from delivery_jobs where company_id=${company} and kind='invitation'`;
      const link = jobs.map(({ payload }) => unseal(payload)).find((mail) => mail.invitationId === id).actionUrl;
      return new URL(link).searchParams.get('token');
    };
    const accept = (token) => acceptRoute(request('/api/auth/invitations/accept', { token, name: 'Imported Admin', password }));
    assert.equal((await accept(await mailFor(expired.id))).status, 400);
    const resetJobs = async () => {
      const jobs = await sql`select id, payload from delivery_jobs where company_id=${company} and kind='password_reset' order by id`;
      return [...jobs];
    };
    const grants = () => sql`select id from recovery_tokens where user_id=${employee.id}`;
    const beforeJobs = await resetJobs();
    const recover = () => recoveryRoute(request('/api/auth/recovery/request', { email }));
    const publicResponse = await recover();
    assert.equal(publicResponse.status, 200);
    assert.deepEqual(await publicResponse.json(), { ok: true });
    assert.equal((await grants()).length, 0, 'pending imports receive no reset grant');
    assert.deepEqual(await resetJobs(), beforeJobs);
    const previousSession = await createSession(employee.id);
    assert.equal(await getSession(previousSession, company), null);

    const legacyGrant = async () => {
      const token = randomUUID();
      const [grant] = await sql`insert into recovery_tokens(user_id,token_hash,expires_at,password_changed_at)
        select id,${tokenDigest(token)},now()+interval '1 hour',password_changed_at from users where id=${employee.id} returning id`;
      return { ...grant, token };
    };
    const reset = (token) => resetRoute(request('/api/auth/recovery/reset', { token, password: nextPassword }));
    const ordinary = await legacyGrant();
    assert.equal((await reset(ordinary.token)).status, 400);

    const recoverySecret = 'isolated-relay-break-glass-test-secret';
    process.env.RELAY_RECOVERY_SECRET = recoverySecret;
    await sql`update companies set owner_email=${email} where id=${company}`;
    const requested = await breakGlassRoute(new Request(new URL('/api/auth/recovery/break-glass', process.env.RELAY_PUBLIC_URL), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${recoverySecret}` },
      body: JSON.stringify({ companyId: company }),
    }));
    assert.equal(requested.status, 404);
    assert.deepEqual((await grants()).map(({ id }) => id), [ordinary.id]);
    assert.deepEqual(await resetJobs(), beforeJobs);
    const emergency = await legacyGrant();
    await sql`insert into people_audit(company_id,actor_user_id,target_user_id,action,details)
      values(${company},${employee.id},${employee.id},'recovery.break_glass_requested',${sql.json({ recoveryTokenId: emergency.id })})`;
    assert.equal((await reset(emergency.token)).status, 400);
    await sql`update companies set owner_email=${ownerEmail} where id=${company}`;

    const [credentials] = await sql`select password_hash, password_changed_at, managed_identity from users where id=${employee.id}`;
    assert.equal(credentials.password_hash, employee.password_hash);
    assert.deepEqual(credentials.password_changed_at, employee.password_changed_at);
    assert.equal(credentials.managed_identity, null);
    assert.deepEqual(await membership(), pending);
    assert.equal((await signInRoute(request('/api/auth/sign-in', { email, password: nextPassword }))).status, 401);
    await assert.rejects(native.getUserByEmail(email), { code: 'auth/user-not-found' });

    const current = await sendInvitation(company, owner.user.id, 'admin', email, 'admin');
    const accepted = await accept(await mailFor(current.id));
    assert.equal(accepted.status, 200);
    const session = accepted.headers.get('set-cookie')?.match(/^relay_session=([^;]+)/)?.[1];
    assert.ok(session);
    assert.equal((await getSession(decodeURIComponent(session), company)).publicUser.id, employee.id);
    assert.deepEqual(await membership(), { ...pending, active: true, awaiting_invitation: false });
    assert.equal(await getSession(previousSession, company), null);
    assert.equal((await reset(ordinary.token)).status, 400);
    assert.equal((await reset(emergency.token)).status, 400);
    assert.equal((await signIn(email, password)).user.id, employee.id);

    assert.equal((await recover()).status, 200);
    const newJobs = (await resetJobs()).filter((job) => !beforeJobs.some(({ id }) => id === job.id));
    assert.equal(newJobs.length, 1, 'recovery queues one reset email after enrollment');
    const [newJob] = newJobs;
    assert.equal((await reset(new URL(unseal(newJob.payload).actionUrl).searchParams.get('token'))).status, 200);
    assert.equal((await signIn(email, nextPassword)).user.role, 'admin');
  });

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
