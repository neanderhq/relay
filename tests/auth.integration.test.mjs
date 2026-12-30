import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { fixture, requireDatabaseUrl } from './integration-support.mjs';
process.env.RELAY_QUEUE_SECRET = 'isolated-integration-test-queue-secret-32-characters';

function configureIdentityFixture(t, projectId) {
  const config = {
    RELAY_PUBLIC_URL: 'http://localhost:3000',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:1',
    NEANDER_AUTH_PROJECT_ID: projectId,
    NEANDER_AUTH_TENANT_ID: 'admission-tenant',
    NEANDER_AUTH_API_KEY: 'fixture-key',
    NEANDER_AUTH_PROVIDERS: 'password',
  };
  const previousEnv = Object.entries(config).map(([key]) => [key, process.env[key]]);
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function within(result, description) {
  return Promise.race([
    result, delay(4000, undefined, { ref: false }).then(() => assert.fail(description)),
  ]);
}

test('PostgreSQL identity schema is reachable for two-company fixtures', async () => {
  const databaseUrl = requireDatabaseUrl();
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { prepare: false });
  try {
    const suffix = Date.now().toString();
    const [companyA] = await sql`insert into companies (name, slug) values (${`Company A ${suffix}`}, ${`company-a-${suffix}`}) returning id`;
    const [companyB] = await sql`insert into companies (name, slug) values (${`Company B ${suffix}`}, ${`company-b-${suffix}`}) returning id`;
    const { hashPassword, tokenDigest } = await import('../lib/auth/crypto.ts');
    const [user] = await sql`insert into users (email, name, password_hash) values (${`person-${suffix}@example.test`}, 'Test Person', ${await hashPassword('correct horse battery staple')}) returning id`;
    await sql`insert into memberships (user_id, company_id, role) values (${user.id}, ${companyA.id}, 'admin'), (${user.id}, ${companyB.id}, 'requester')`;
    const { createSession, getSession, requestRecovery, resetPassword } = await import('../lib/auth/service.ts');
    const { IdentityThrottled } = await import('../lib/auth/managed-identity.ts');
    const { createPerson, listPeople, updatePerson } = await import('../lib/people/service.ts');
    const token = await createSession(user.id);
    assert.equal((await getSession(token, companyA.id)).membership.role, 'admin');
    assert.equal((await getSession(token, '00000000-0000-0000-0000-000000000000')), null);
    const email = `person-${suffix}@example.test`;
    const olderRecovery = await requestRecovery(email);
    await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${user.id}`;
    const recovery = await requestRecovery(email);
    assert.ok(olderRecovery);
    assert.ok(recovery);
    assert.equal(await resetPassword(recovery, 'new secure password 123'), true);
    assert.equal(await resetPassword(recovery, 'another secure password 123'), false);
    assert.equal(await resetPassword(olderRecovery, 'another secure password 123'), false);
    assert.equal(await getSession(token, companyA.id), null);

    const nextSession = await createSession(user.id);
    await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${user.id}`;
    const concurrentRecovery = await requestRecovery(email);
    assert.ok(concurrentRecovery);
    const firstReset = resetPassword(concurrentRecovery, 'first fictional recovery password');
    await Promise.all([
      assert.rejects(resetPassword(concurrentRecovery, 'second fictional recovery password'), IdentityThrottled),
      firstReset.then((result) => assert.equal(result, true)),
    ]);
    const [remaining] = await sql`select count(*)::int as total from recovery_tokens where user_id = ${user.id} and used_at is null`;
    assert.equal(remaining.total, 0);
    const [session] = await sql`select revoked_at from sessions where token_hash = ${tokenDigest(nextSession)}`;
    assert.ok(session.revoked_at);

    await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${user.id}`;
    const stale = await requestRecovery(email);
    assert.ok(stale);
    await sql`update recovery_tokens set password_changed_at = password_changed_at - interval '1 second' where token_hash = ${tokenDigest(stale)}`;
    assert.equal(await resetPassword(stale, 'another secure password 123'), false);
    const staleLegacy = `stale-legacy-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at, created_at)
      select id, ${tokenDigest(staleLegacy)}, now() + interval '1 hour', password_changed_at - interval '1 second'
      from users where id = ${user.id}`;
    assert.equal(await resetPassword(staleLegacy, 'another secure password 123'), false);
    const legacy = `legacy-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${user.id}, ${tokenDigest(legacy)}, now() + interval '1 hour')`;
    assert.equal(await resetPassword(legacy, 'new secure password 123'), true);

    await sql`update users set active = true where id = ${user.id}`;
    const createdPerson = await createPerson(companyA.id, user.id, 'admin', { email: `other-${suffix}@example.test`, name: 'Other Person', password: 'correct horse battery staple', role: 'requester' });
    assert.equal((await listPeople(companyA.id)).people.some((person) => person.id === createdPerson.id), true);
    assert.equal((await listPeople(companyB.id)).people.some((person) => person.id === createdPerson.id), false);
    await assert.rejects(() => updatePerson(companyA.id, user.id, 'admin', user.id, { active: false }), /retain an active admin/);
    await updatePerson(companyA.id, user.id, 'admin', createdPerson.id, { role: 'admin' });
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

test('sign-in admission leaves the pool free during managed verification and rechecks session eligibility', async (t) => {
  const { addUser, companyId, sql, userId } = await fixture(t);
  const { getSql } = await import('../db/client.ts');
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { createSession, getSession } = await import('../lib/auth/service.ts');
  const { sessionToken } = await import('../lib/auth/http.ts');
  const { POST } = await import('../app/api/auth/sign-in/route.ts');
  configureIdentityFixture(t, 'relay-admission-test');
  const identity = managedIdentity();
  const accounts = new Map();
  for (let i = 0; i < 4; i++) {
    const user = await addUser('requester');
    await sql`update users set password_hash = 'managed', managed_identity = ${identity.realm + user.id},
      password_changed_at = date_trunc('second', now()) + interval '123456 microseconds' - interval '1 minute' where id = ${user.id}`;
    accounts.set(user.email, { ...user, started: Promise.withResolvers() });
  }
  const authorizedToken = await createSession(userId);
  const providerGate = Promise.withResolvers();
  const provider = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'http://127.0.0.1:1');
    const { email } = JSON.parse(options.body);
    const user = accounts.get(email);
    assert.ok(user, 'Only admitted fixture accounts reach the provider');
    user.started.resolve();
    await providerGate.promise;
    return Response.json({ idToken: email });
  });
  t.mock.method(identity.tenant, 'verifyIdToken', async (email) => ({
    uid: accounts.get(email).id, email, firebase: { tenant: identity.tenantId },
  }));
  t.mock.method(identity.tenant, 'getUser', async (uid) => ({
    email: [...accounts.values()].find((user) => user.id === uid).email,
    metadata: {},
  }));

  const pool = getSql();
  const checkouts = t.mock.method(pool, 'connect');
  const post = (email) => POST(new Request('http://localhost:3000/api/auth/sign-in', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' },
    body: JSON.stringify({ email, password: 'Fictional sign-in password' }),
  }));
  const [current, withoutMembership, changedCredential, inactive] = accounts.values();
  const pending = [];
  const start = (email) => {
    const result = post(email);
    pending.push(result);
    // Observe failures during cleanup even if a readiness assertion fails first.
    result.catch(() => {});
    return result;
  };
  try {
    const successful = start(current.email);
    await within(current.started.promise, 'The first sign-in must reach the provider');
    assert.equal(pool.idleCount, pool.totalCount, 'Provider verification must release its database connection');

    let before = checkouts.mock.callCount();
    const duplicate = await within(start(` ${current.email.toUpperCase()} `), 'The duplicate must return while verification is pending');
    assert.equal(duplicate.status, 429);
    assert.equal(checkouts.mock.callCount(), before, 'The rejected duplicate must not acquire a connection');
    assert.equal(provider.mock.callCount(), 1);

    const membershipSignIn = start(withoutMembership.email);
    const credentialSignIn = start(changedCredential.email);
    const inactiveSignIn = start(inactive.email);
    await within(Promise.all([withoutMembership, changedCredential, inactive].map((user) => user.started.promise)), 'The remaining slots must reach the provider');
    before = checkouts.mock.callCount();
    const overflow = await within(start('extra@example.test'), 'The admission limit must reject immediately');
    assert.equal(overflow.status, 429);
    assert.equal(checkouts.mock.callCount(), before, 'The rejected extra account must not acquire a connection');
    assert.equal(provider.mock.callCount(), 4);
    assert.equal((await within(getSession(authorizedToken, companyId), 'The authorized read must complete while verification is pending')).publicUser.id, userId);

    await sql`update memberships set active = false where user_id = ${withoutMembership.id}`;
    await sql`update users set password_changed_at = password_changed_at + interval '1 microsecond' where id = ${changedCredential.id}`;
    await sql`update users set active = false where id = ${inactive.id}`;
    providerGate.resolve();
    assert.equal((await membershipSignIn).status, 401);
    assert.equal((await credentialSignIn).status, 401);
    assert.equal((await inactiveSignIn).status, 401);
    const response = await successful;
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const token = await sessionToken(new Request('http://localhost:3000', { headers: { cookie } }));
    assert.equal((await getSession(token, companyId)).publicUser.id, current.id);
    assert.equal((await post(current.email)).status, 200, 'A completed attempt releases its admission slot');
  } finally {
    providerGate.resolve();
    await Promise.allSettled(pending);
  }
});

test('invitation and reset claims keep database capacity available and consume each grant once', async (t) => {
  const { addUser, companyId, otherCompanyId, sql, userId } = await fixture(t);
  const { getSql } = await import('../db/client.ts');
  const { newOpaqueToken, tokenDigest } = await import('../lib/auth/crypto.ts');
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { createSession, getSession, requestRecovery } = await import('../lib/auth/service.ts');
  const { POST: accept } = await import('../app/api/auth/invitations/accept/route.ts');
  const { POST: requestLink } = await import('../app/api/auth/recovery/request/route.ts');
  const { POST: reset } = await import('../app/api/auth/recovery/reset/route.ts');
  configureIdentityFixture(t, 'relay-grant-admission-test');
  const identity = managedIdentity();
  const accounts = new Map();

  async function addManagedUser() {
    const user = await addUser('requester');
    await sql`update users set password_hash = 'managed', managed_identity = ${identity.realm + user.id} where id = ${user.id}`;
    const account = { ...user, started: Promise.withResolvers() };
    accounts.set(user.email, account);
    return account;
  }

  async function invitation(user) {
    const token = newOpaqueToken();
    await sql`insert into invitations (company_id, email, role, token_hash, expires_at, invited_by)
      values (${otherCompanyId}, ${user.email}, 'requester', ${tokenDigest(token)}, now() + interval '1 hour', ${userId})`;
    return token;
  }

  function post(handler, path, token) {
    return handler(new Request(`http://localhost:3000${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' },
      body: JSON.stringify({ token, name: 'Fictional claimant', password: 'Fictional grant password' }),
    }));
  }
  const acceptGrant = (token) => post(accept, '/api/auth/invitations/accept', token);
  const resetGrant = (token) => post(reset, '/api/auth/recovery/reset', token);

  const invited = await addManagedUser();
  const recovering = await addManagedUser();
  const invitationToken = await invitation(invited);
  const resetToken = await requestRecovery(recovering.email);
  assert.ok(resetToken);
  const authorizedToken = await createSession(userId);
  const providerGate = Promise.withResolvers();
  const verify = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'http://127.0.0.1:1');
    const { email } = JSON.parse(options.body);
    accounts.get(email).started.resolve();
    await providerGate.promise;
    return Response.json({ idToken: email });
  });
  t.mock.method(identity.tenant, 'verifyIdToken', async (email) => ({
    uid: accounts.get(email).id, email, firebase: { tenant: identity.tenantId },
  }));
  const lookup = t.mock.method(identity.tenant, 'getUserByEmail', async (email) => ({ uid: accounts.get(email).id }));
  const update = t.mock.method(identity.tenant, 'updateUser', async (uid) => {
    const account = [...accounts.values()].find((user) => user.id === uid);
    account.started.resolve();
    await providerGate.promise;
  });
  t.mock.method(identity.tenant, 'revokeRefreshTokens', async () => {});

  const pool = getSql();
  const checkouts = t.mock.method(pool, 'connect');
  const pending = [];
  function start(result) {
    pending.push(result);
    result.catch(() => {});
    return result;
  }

  try {
    // Hold only the identity advisory lock so a row-lock timeout cannot mask a missing identity lock.
    await sql.begin(async (tx) => {
      for (const { email } of [invited, recovering]) {
        await tx`select pg_advisory_xact_lock(hashtext('relay-managed-identity'), hashtext(${email}))`;
      }
      const invitationBlocked = start(acceptGrant(invitationToken));
      const resetBlocked = start(resetGrant(resetToken));
      const [invitationResponse, resetResponse] = await within(
        Promise.all([invitationBlocked, resetBlocked]), 'Both claims must return while the advisory locks are held',
      );
      assert.equal(invitationResponse.status, 429, 'Invitation acceptance respects the identity lock');
      assert.equal(resetResponse.status, 429, 'Password reset respects the identity lock');
      assert.equal(verify.mock.callCount(), 0, 'A blocked invitation must not verify credentials');
      assert.equal(lookup.mock.callCount(), 0, 'A blocked reset must not look up the managed account');
      assert.equal(update.mock.callCount(), 0, 'A blocked reset must not change credentials');
    });

    const accepted = start(acceptGrant(invitationToken));
    const recovered = start(resetGrant(resetToken));
    await within(Promise.all([invited.started.promise, recovering.started.promise]), 'Both claims must reach the provider after the locks are released');
    let before = checkouts.mock.callCount();
    assert.equal((await within(start(acceptGrant(invitationToken)), 'Duplicate invitation must return promptly')).status, 429);
    assert.equal((await within(start(resetGrant(resetToken)), 'Duplicate reset must return promptly')).status, 429);
    assert.equal(checkouts.mock.callCount(), before, 'Duplicate grants must return before checking out a connection');

    const linkResponse = await within(start(requestLink(new Request('http://localhost:3000/api/auth/recovery/request', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: recovering.email }),
    }))), 'A reset-link request must return while managed redemption holds the account lock');
    assert.equal(linkResponse.status, 200);
    assert.deepEqual(await linkResponse.json(), { ok: true });
    assert.equal(pool.totalCount - pool.idleCount, 2, 'The link request must release its connection');
    assert.equal(pool.waitingCount, 0);
    assert.equal((await sql`select id from recovery_tokens where user_id = ${recovering.id}`).length, 1);

    const extraInvitee = await addManagedUser();
    const extraRecovering = await addManagedUser();
    const extraInvitation = start(acceptGrant(await invitation(extraInvitee)));
    const extraResetToken = await requestRecovery(extraRecovering.email);
    assert.ok(extraResetToken);
    const extraReset = start(resetGrant(extraResetToken));
    await within(Promise.all([extraInvitee.started.promise, extraRecovering.started.promise]), 'The remaining slots must reach the provider');
    before = checkouts.mock.callCount();
    assert.equal((await within(start(acceptGrant(newOpaqueToken())), 'The shared grant cap must return promptly')).status, 429);
    assert.equal(checkouts.mock.callCount(), before, 'Admission must enforce the shared cap before a checkout');
    assert.equal(pool.totalCount - pool.idleCount, 4);
    assert.equal(pool.waitingCount, 0);
    assert.equal((await within(getSession(authorizedToken, companyId), 'An unrelated authorized read must complete')).publicUser.id, userId);

    providerGate.resolve();
    const responses = await within(Promise.all([accepted, recovered, extraInvitation, extraReset]), 'Admitted grants must complete');
    assert.deepEqual(responses.map((response) => response.status), [200, 200, 200, 200]);
    assert.equal((await acceptGrant(invitationToken)).status, 400, 'The invitation was consumed exactly once');
    assert.equal((await resetGrant(resetToken)).status, 400, 'The reset was consumed exactly once');
    assert.equal(verify.mock.callCount(), 2);
    assert.equal(update.mock.callCount(), 2);
  } finally {
    providerGate.resolve();
    await Promise.allSettled(pending);
  }
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); } });
