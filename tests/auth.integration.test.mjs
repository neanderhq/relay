import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { fixture, requireDatabaseUrl } from './integration-support.mjs';
process.env.RELAY_QUEUE_SECRET = 'isolated-integration-test-queue-secret-32-characters';
test('PostgreSQL identity schema is reachable for two-company fixtures', async () => {
  const databaseUrl = requireDatabaseUrl();
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { prepare: false });
  try {
    const suffix = Date.now().toString();
    const [companyA] = await sql`insert into companies (name, slug) values (${`Company A ${suffix}`}, ${`company-a-${suffix}`}) returning id`;
    const [companyB] = await sql`insert into companies (name, slug) values (${`Company B ${suffix}`}, ${`company-b-${suffix}`}) returning id`;
    const { hashPassword } = await import('../lib/auth/crypto.ts');
    const [user] = await sql`insert into users (email, name, password_hash) values (${`person-${suffix}@example.test`}, 'Test Person', ${await hashPassword('correct horse battery staple')}) returning id`;
    await sql`insert into memberships (user_id, company_id, role) values (${user.id}, ${companyA.id}, 'admin'), (${user.id}, ${companyB.id}, 'requester')`;
    const { createSession, getSession, requestRecovery, resetPassword } = await import('../lib/auth/service.ts');
    const { createPerson, listPeople, updatePerson } = await import('../lib/people/service.ts');
    const token = await createSession(user.id);
    assert.equal((await getSession(token, companyA.id)).membership.role, 'admin');
    assert.equal((await getSession(token, '00000000-0000-0000-0000-000000000000')), null);
    const recovery = await requestRecovery(`person-${suffix}@example.test`);
    assert.ok(recovery);
    assert.equal(await resetPassword(recovery, 'new secure password 123'), true);
    assert.equal(await resetPassword(recovery, 'another secure password 123'), false);
    assert.equal(await getSession(token, companyA.id), null);
    await sql`update users set active = true where id = ${user.id}`;
    const createdPerson = await createPerson(companyA.id, user.id, 'admin', { email: `other-${suffix}@example.test`, name: 'Other Person', password: 'correct horse battery staple', role: 'requester' });
    assert.equal((await listPeople(companyA.id)).people.some((person) => person.id === createdPerson.id), true);
    assert.equal((await listPeople(companyB.id)).people.some((person) => person.id === createdPerson.id), false);
    await assert.rejects(() => updatePerson(companyA.id, user.id, 'admin', user.id, { active: false }), /retain an active admin/);
    await updatePerson(companyA.id, user.id, 'admin', createdPerson.id, { role: 'admin' });
    const { tokenDigest } = await import('../lib/auth/crypto.ts');
    const pendingRecovery = `pending-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${createdPerson.id}, ${tokenDigest(pendingRecovery)}, now() + interval '1 hour')`;
    await updatePerson(companyA.id, user.id, 'admin', createdPerson.id, { active: false });
    assert.equal(await resetPassword(pendingRecovery, 'NewSafePass123!'), false);
    assert.ok((await sql`select used_at from recovery_tokens where token_hash=${tokenDigest(pendingRecovery)}`)[0].used_at);
    await assert.rejects(() => updatePerson(companyB.id, user.id, 'admin', createdPerson.id, { active: true }), /Person not found/);
    const expiredToken = `expired-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${user.id}, ${tokenDigest(expiredToken)}, now() - interval '1 minute')`;
    assert.equal(await resetPassword(expiredToken, 'new secure password 123'), false);
    const inactiveToken = `inactive-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${user.id}, ${tokenDigest(inactiveToken)}, now() + interval '1 hour')`;
    await sql`update users set active = false where id = ${user.id}`;
    assert.equal(await resetPassword(inactiveToken, 'new secure password 123'), false);
    assert.equal(await getSession(token, companyA.id), null);
    await sql`delete from companies where id in (${companyA.id}, ${companyB.id})`;
  } finally { await sql.end();  }
});

test('managed sign-in rejects overlapping attempts while other sessions remain available', async (t) => {
  const { sql, companyId, requesterId, addUser } = await fixture(t);
  const { getSql } = await import('../db/client.ts');
  const { IdentityThrottled, managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { createSession, getSession, signIn } = await import('../lib/auth/service.ts');
  const account = await addUser('requester');
  const unrelatedToken = await createSession(requesterId);
  const providerEnv = {
    NEANDER_AUTH_PROJECT_ID: 'demo-relay-sign-in', NEANDER_AUTH_TENANT_ID: 'fixture-tenant',
    NEANDER_AUTH_API_KEY: 'fixture-key', NEANDER_AUTH_PROVIDERS: 'password',
  };
  const previous = Object.keys(providerEnv).map((key) => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, providerEnv);
  const identity = managedIdentity();
  const uid = 'fixture-account';
  await sql`update users set managed_identity=${identity.realm + uid}, password_hash='managed' where id=${account.id}`;

  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    assert.equal(++calls, 1);
    started.resolve();
    await release.promise;
    return Response.json({ idToken: 'fixture-token' });
  });
  t.mock.method(identity.tenant, 'verifyIdToken', async () => ({ uid, email: account.email, firebase: { tenant: identity.tenantId } }));
  t.mock.method(identity.tenant, 'getUser', async () => ({ email: account.email, metadata: {} }));

  const password = 'Fictional Relay sign-in password';
  const pending = signIn(account.email, password);
  try {
    await Promise.race([started.promise, pending.then(() => assert.fail('Expected managed password verification'))]);
    const pool = getSql();
    assert.equal(pool.idleCount, pool.totalCount);
    const connect = t.mock.method(pool, 'connect');
    await Promise.all([account.email, ` ${account.email.toUpperCase()} `].map((email) =>
      assert.rejects(signIn(email, password), IdentityThrottled)));
    assert.equal(connect.mock.callCount(), 0);
    assert.equal((await getSession(unrelatedToken, companyId)).publicUser.id, requesterId);
  } finally {
    release.resolve();
    await pending;
  }
  const { token } = await pending;
  assert.equal((await getSession(token, companyId)).publicUser.id, account.id);
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); } });
