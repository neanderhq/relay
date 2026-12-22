import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql as statement } from 'drizzle-orm';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import pg from 'pg';
import postgres from 'postgres';
import { POST as postSignIn } from '../app/api/auth/sign-in/route.ts';
import { getDb, getSql } from '../db/client.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { sessionToken } from '../lib/auth/http.ts';
import { lockIdentity, managedIdentity } from '../lib/auth/managed-identity.ts';
import { createFirstCompany } from '../lib/auth/setup.ts';
import { acceptInvitation, createSession, getSession, requestBreakGlassRecovery, requestRecovery, resetPassword, revokeSession, signIn } from '../lib/auth/service.ts';
import { updatePerson } from '../lib/people/service.ts';
import { applyImport, previewImport } from '../lib/people/workflows.ts';
import { seedTemplate } from '../scripts/seed-template.mjs';
import { companyId, people } from '../scripts/template-fixtures.mjs';
import { unseal } from '../lib/jobs/queue.ts';
import { project, publisherFixture, publisherLink } from './publisher-fixture.mjs';
import { requestPublisherLink } from '../lib/auth/publisher.ts';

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
    await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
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

  const importedEmail = 'invited-staff@example.invalid';
  const batch = await previewImport(owner.company.id, owner.user.id, 'admin',
    `email,name,role,department,site,group\n${importedEmail},Invited Staff,admin,,,\n`, randomUUID());
  await applyImport(owner.company.id, owner.user.id, 'admin', batch.id);
  assert.equal(await requestRecovery(importedEmail), null);
  await assert.rejects(native.getUserByEmail(importedEmail), { code: 'auth/user-not-found' });
  const [importMail] = await sql`select payload from delivery_jobs where company_id=${owner.company.id} and kind='invitation'`;
  const importToken = new URL(unseal(importMail.payload).actionUrl).searchParams.get('token');
  const imported = await acceptInvitation(importToken, 'Invited Staff', password);
  assert.equal((await getSession(imported.token, owner.company.id)).membership.role, 'admin');
  assert.equal((await native.getUserByEmail(importedEmail)).email, importedEmail);
  const importedRecovery = await requestRecovery(importedEmail);
  assert.ok(importedRecovery);
  assert.equal(await resetPassword(importedRecovery, nextPassword), true);
  assert.equal((await signIn(importedEmail, nextPassword)).user.role, 'admin');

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
  await assert.rejects(acceptInvitation(secondInvite, 'Jamie', nextPassword), /existing Neander IT Service Desk password/);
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
  const [{ password_hash: legacyHash }] = await sql`select password_hash from users where id = ${demo.id}`;

  for (const lock of ['advisory', 'row']) {
    await t.test(`legacy sign-in returns a bounded 429 under ${lock} lock contention`, async (t) => {
      const email = `legacy-${lock}@example.invalid`;
      const [{ id }] = await sql`insert into users (email, name, password_hash)
        values (${email}, 'Legacy account', ${legacyHash}) returning id`;
      await sql`insert into memberships (company_id, user_id, role) values (${companyId}, ${id}, 'requester')`;
      const createUser = t.mock.method(managedIdentity().tenant, 'createUser');
      const origin = process.env.RELAY_PUBLIC_URL;
      const signInRequest = () => postSignIn(new Request(`${origin}/api/auth/sign-in`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ email, password: seedPassword }),
      }));

      let attemptedSignIn;
      const deadline = new AbortController();
      try {
        await getDb().transaction(async (tx) => {
          if (lock === 'advisory') await lockIdentity(tx, email);
          else await tx.execute(statement`SELECT id FROM users WHERE id = ${id} FOR UPDATE`);
          attemptedSignIn = signInRequest();
          const result = await Promise.race([
            attemptedSignIn,
            delay(4000, undefined, { signal: deadline.signal, ref: false }).then(() => {
              assert.fail('Sign-in must finish while the competing transaction still holds its lock');
            }),
          ]);
          assert.equal(result.status, 429);
          assert.equal(result.headers.has('set-cookie'), false);
        });
      } finally {
        deadline.abort();
        // The transaction has released its lock even if the deadline fired.
        await attemptedSignIn?.catch(() => {});
      }

      assert.equal(createUser.mock.callCount(), 0);
      const [legacy] = await sql`select password_hash, managed_identity from users where id = ${id}`;
      assert.equal(legacy.password_hash, legacyHash);
      assert.equal(legacy.managed_identity, null);
      const sessionCount = async () => (await sql`select count(*)::int as total from sessions where user_id = ${id}`)[0].total;
      assert.equal(await sessionCount(), 0);

      const retry = await signInRequest();
      assert.equal(retry.status, 200);
      assert.equal(createUser.mock.callCount(), 1);
      const [enrolled] = await sql`select password_hash, managed_identity from users where id = ${id}`;
      assert.equal(enrolled.password_hash, 'managed');
      assert.equal(enrolled.managed_identity, `${project}/${tenantId}/${(await native.getUserByEmail(email)).uid}`);
      assert.equal(await sessionCount(), 1);
      const cookie = retry.headers.get('set-cookie');
      assert.ok(cookie);
      const token = await sessionToken(new Request(origin, { headers: { cookie: cookie.split(';')[0] } }));
      assert.equal((await getSession(token, companyId)).publicUser.id, id);
    });
  }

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
