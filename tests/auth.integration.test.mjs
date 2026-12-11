import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto, { createHmac } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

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

test('a forbidden people edit returns while the target account is locked', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  const administrator = await addUser('admin');
  const manager = await addUser('it_manager');
  const { createSession } = await import('../lib/auth/service.ts');
  const { PATCH } = await import('../app/api/people/[userId]/route.ts');
  const cookie = await createSession(manager.id);
  await sql.begin(async tx => {
    await tx`select id from users where id=${administrator.id} for update`;
    const response = await Promise.race([
      PATCH(new Request(`http://localhost:3000/api/people/${administrator.id}?companyId=${companyId}`, {
        method:'PATCH',headers:{cookie:`relay_session=${cookie}`,'content-type':'application/json'},
        body:JSON.stringify({name:'Denied fixture edit'}),
      }),{params:Promise.resolve({userId:administrator.id})}),
      delay(2000,undefined,{ref:false}).then(()=>assert.fail('A denied edit waited on the administrator lock')),
    ]);
    assert.equal(response.status,400);
    assert.equal((await response.json()).error,'Role is not permitted');
  });
});

test('queued sign-in candidates leave capacity for authenticated reads', async (t) => {
  const { companyId, addUser } = await fixture(t);
  const { createSession } = await import('../lib/auth/service.ts');
  const { getSql } = await import('../db/client.ts');
  const { GET: people } = await import('../app/api/people/route.ts');
  const { POST: signIn } = await import('../app/api/auth/sign-in/route.ts');
  const administrator = await addUser('admin');
  const candidates = await Promise.all(Array.from({length:3},()=>addUser('requester')));
  const cookie = await createSession(administrator.id);
  const pool = getSql();
  const query = pool.query.bind(pool);
  const twoStarted = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let held = 0, peak = 0;
  t.mock.method(pool,'query',async (statement,...args)=>{
    const source = typeof statement==='string'?statement:statement.text;
    if (!source.includes('string_agg') || !source.includes('people_audit')) return query(statement,...args);
    const client = await pool.connect();
    try {
      held++;
      peak=Math.max(peak,held);
      if(held===2)twoStarted.resolve();
      await resume.promise;
      return await client.query(statement,...args);
    } finally {
      held--;
      client.release();
    }
  });
  const pending=candidates.map(({email})=>signIn(new Request('http://localhost:3000/api/auth/sign-in',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({email,password:'Invalid fixture password'}),
  })));
  try {
    await Promise.race([twoStarted.promise,delay(1000,undefined,{ref:false}).then(()=>assert.fail('Expected two candidate reads'))]);
    const response=await people(new Request('http://localhost:3000/api/people?companyId='+companyId,{
      headers:{cookie:'relay_session='+cookie},
    }));
    assert.equal(response.status,200);
  } finally { resume.resolve(); }
  assert.deepEqual((await Promise.all(pending)).map(response=>response.status),[401,401,401]);
  assert.equal(peak,2);
});

test('provider password recovery invalidates an older sign-in even when Relay rolls back', async (t) => {
  const { sql, companyId, otherCompanyId, userId, addUser } = await fixture(t);
  const account = await addUser('admin');
  const environment = {
    NEANDER_AUTH_PROJECT_ID:'demo-relay-password-recovery',NEANDER_AUTH_TENANT_ID:'fixture-tenant',
    NEANDER_AUTH_API_KEY:'fixture-key',NEANDER_AUTH_PROVIDERS:'password',FIREBASE_AUTH_EMULATOR_HOST:'127.0.0.1:9099',
  };
  const previous = Object.keys(environment).map(key=>[key,process.env[key]]);
  t.after(()=>{
    for(const [key,value] of previous){
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
  });
  Object.assign(process.env,environment);
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { tokenDigest } = await import('../lib/auth/crypto.ts');
  const { POST: signIn } = await import('../app/api/auth/sign-in/route.ts');
  const { POST: reset } = await import('../app/api/auth/recovery/reset/route.ts');
  const { POST: acceptInvitation } = await import('../app/api/auth/invitations/accept/route.ts');
  const { GET: people } = await import('../app/api/people/route.ts');
  const identity = managedIdentity();
  const uid = 'fixture-' + account.id;
  const originalPassword = 'Original fictional Relay login';
  const replacement = 'Replacement fictional Relay login';
  const oldAuthTime = Math.floor(Date.now()/1000)-8;
  let revokedAt = 0;
  let providerPassword = originalPassword;
  const verified = Promise.withResolvers();
  const release = Promise.withResolvers();
  const token = 'isolated-rollback-password-reset';
  const providerUser = () => ({ uid,email:account.email,metadata:{},tokensValidAfterTime:new Date(revokedAt*1000).toISOString() });
  await sql`update users set managed_identity=${identity.realm+uid},password_hash='managed' where id=${account.id}`;
  const [original] = await sql`select password_changed_at from users where id=${account.id}`;
  await sql`insert into recovery_tokens(user_id,token_hash,expires_at) values (${account.id},${tokenDigest(token)},now()+interval '1 hour')`;
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    const { password } = JSON.parse(options.body);
    if(password!==providerPassword)return Response.json({error:{message:'INVALID_PASSWORD'}},{status:400});
    return Response.json({idToken:password===originalPassword?'older-fixture-token':'current-fixture-token'});
  });
  let freshAuthTime=oldAuthTime;
  t.mock.method(identity.tenant,'verifyIdToken',async idToken=>{
    const older=idToken==='older-fixture-token';
    if(older){verified.resolve();await release.promise;}
    return {uid,email:account.email,auth_time:older?oldAuthTime:freshAuthTime,firebase:{tenant:identity.tenantId}};
  });
  t.mock.method(identity.tenant,'getUserByEmail',async ()=>providerUser());
  t.mock.method(identity.tenant,'getUser',async ()=>providerUser());
  t.mock.method(identity.tenant,'updateUser',async (_uid,input)=>{providerPassword=input.password;return providerUser();});
  t.mock.method(identity.tenant,'revokeRefreshTokens',async ()=>{revokedAt=oldAuthTime;});
  const post = (path,body)=>new Request('http://localhost:3000/api/auth/'+path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  });
  const login = password=>signIn(post('sign-in',{email:account.email,password}));
  const earlier = login(originalPassword);
  try {
    await Promise.race([verified.promise,earlier.then(()=>assert.fail('Expected the prior native authentication'))]);
    await sql.unsafe(`
      CREATE FUNCTION relay_fixture_reject_recovery() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'fixture recovery commit rejected'; END; $$;
      CREATE TRIGGER relay_fixture_reject_recovery BEFORE UPDATE ON recovery_tokens
        FOR EACH ROW EXECUTE FUNCTION relay_fixture_reject_recovery();
    `);
    try {
      await assert.rejects(reset(post('recovery/reset',{token,password:replacement})), error=>
        error.cause?.message==='fixture recovery commit rejected');
    } finally {
      await sql.unsafe('DROP TRIGGER relay_fixture_reject_recovery ON recovery_tokens; DROP FUNCTION relay_fixture_reject_recovery();');
    }
    assert.equal(providerPassword,replacement);
    assert.equal(revokedAt,oldAuthTime);
    const [local] = await sql`select u.password_changed_at,r.used_at from users u join recovery_tokens r on r.user_id=u.id where u.id=${account.id}`;
    assert.deepEqual(local,{password_changed_at:original.password_changed_at,used_at:null});
  } finally {
    release.resolve();
  }
  const previousLogin = await earlier;
  assert.equal(previousLogin.status,503);
  assert.equal(previousLogin.headers.get('set-cookie'),null);
  const sameSecond = await login(replacement);
  assert.equal(sameSecond.status,503);
  assert.equal(sameSecond.headers.get('set-cookie'),null);
  assert.equal((await sql`select id from sessions where user_id=${account.id}`).length,0);
  const inviteToken='isolated-existing-account-invitation';
  const [invitation]=await sql`insert into invitations(company_id,email,role,token_hash,expires_at,invited_by)
    values(${otherCompanyId},${account.email},'admin',${tokenDigest(inviteToken)},now()+interval '1 hour',${userId}) returning id`;
  const accept=()=>acceptInvitation(post('invitations/accept',{token:inviteToken,password:replacement}));
  const unresolved=await accept();
  assert.equal(unresolved.status,503);
  assert.equal(unresolved.headers.get('set-cookie'),null);
  assert.equal((await sql`select used_at from invitations where id=${invitation.id}`)[0].used_at,null);
  assert.equal((await sql`select user_id from memberships where user_id=${account.id} and company_id=${otherCompanyId}`).length,0);
  freshAuthTime=oldAuthTime+1;
  const freshLogin = await login(replacement);
  assert.equal(freshLogin.status,200);
  const requestPeople = session=>people(new Request(`http://localhost:3000/api/people?companyId=${companyId}`,{headers:{cookie:session}}));
  const freshCookie=freshLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await requestPeople(freshCookie)).status,200);
  const [lease] = await sql`select provider_authenticated_at,created_at from sessions where user_id=${account.id}`;
  assert.equal(lease.provider_authenticated_at.getTime(),freshAuthTime*1000);
  assert.ok(lease.created_at>lease.provider_authenticated_at);
  const accepted=await accept();
  assert.equal(accepted.status,200);
  assert.equal((await people(new Request(`http://localhost:3000/api/people?companyId=${otherCompanyId}`,{
    headers:{cookie:accepted.headers.get('set-cookie').split(';')[0]},
  }))).status,200);
  assert.ok((await sql`select used_at from invitations where id=${invitation.id}`)[0].used_at);
  revokedAt=freshAuthTime;
  const [stillActive]=await sql`select revoked_at,expires_at from sessions
    where user_id=${account.id} and token_hash=${tokenDigest(freshCookie.slice('relay_session='.length))}`;
  assert.equal(stillActive.revoked_at,null);
  assert.ok(stillActive.expires_at>new Date());
  assert.equal((await requestPeople(freshCookie)).status,403);
  const { createSession } = await import('../lib/auth/service.ts');
  const migratedToken=await createSession(account.id);
  const [migrated]=await sql`select created_at,provider_authenticated_at,revoked_at from sessions
    where token_hash=${tokenDigest(migratedToken)}`;
  assert.equal(migrated.provider_authenticated_at,null);
  assert.equal(migrated.revoked_at,null);
  assert.ok(migrated.created_at.getTime()>revokedAt*1000);
  assert.equal((await requestPeople('relay_session='+migratedToken)).status,403);
});

test('legacy sign-ins can wait briefly for same-account and unrelated password checks', async (t) => {
  const { sql, addUser } = await fixture(t);
  const { hashPassword } = await import('../lib/auth/crypto.ts');
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { signIn } = await import('../lib/auth/service.ts');
  const { POST: signInRoute } = await import('../app/api/auth/sign-in/route.ts');
  assert.equal(managedIdentity(), null);
  const password = 'Correct isolated Relay sign-in';
  const firstIncorrect = 'Incorrect isolated Relay sign-in one';
  const secondIncorrect = 'Incorrect isolated Relay sign-in two';
  const [first, second, waiting] = await Promise.all(Array.from({ length: 3 }, () => addUser('requester')));
  const hash = await hashPassword(password);
  await sql`update users set managed_identity=null,password_hash=${hash} where id in ${sql([first.id, second.id, waiting.id])}`;

  const callbacks = new Map();
  const checking = Promise.withResolvers();
  const actualScrypt = crypto.scrypt;
  const hashFixture = t.mock.method(crypto, 'scrypt', (candidate, ...args) => {
    if (candidate !== firstIncorrect && candidate !== secondIncorrect) return Reflect.apply(actualScrypt, crypto, [candidate, ...args]);
    callbacks.set(candidate, args.at(-1));
    if (callbacks.size === 2) checking.resolve();
  });
  syncBuiltinESMExports();
  const pending = [signIn(first.email, firstIncorrect), signIn(second.email, secondIncorrect)];
  try {
    await Promise.race([
      checking.promise,
      delay(1000, undefined, { ref: false }).then(() => assert.fail('Two independent checks did not start')),
    ]);
    const retry = signInRoute(new Request('http://localhost:3000/api/auth/sign-in', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: first.email, password }),
    }));
    const outcome = Promise.allSettled([signIn(waiting.email, password)]);
    await delay(25);
    const releaseFirst = callbacks.get(firstIncorrect);
    callbacks.delete(firstIncorrect);
    releaseFirst(null, Buffer.alloc(64));
    const response = await retry;
    assert.equal(response.status, 200);
    assert.ok(response.headers.has('set-cookie'));
    const [result] = await outcome;
    assert.equal(result.status, 'fulfilled', result.reason?.message);
    assert.equal(result.value?.user.id, waiting.id);
    assert.equal(callbacks.size, 1);
  } finally {
    for (const callback of callbacks.values()) callback(null, Buffer.alloc(64));
    hashFixture.mock.restore();
    syncBuiltinESMExports();
    await Promise.all(pending);
  }
});

test('managed sign-in limits pending attempts and rechecks account state before issuing sessions', async (t) => {
  const { sql, companyId, requesterId, addUser } = await fixture(t);
  const { getSql } = await import('../db/client.ts');
  const { hashPassword, tokenDigest } = await import('../lib/auth/crypto.ts');
  const { IdentityThrottled, managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { createSession, getSession, requestBreakGlassRecovery, requestRecovery, signIn } = await import('../lib/auth/service.ts');
  const unrelatedToken = await createSession(requesterId);
  const providerEnv = {
    NEANDER_AUTH_PROJECT_ID: 'demo-relay-sign-in', NEANDER_AUTH_TENANT_ID: 'fixture-tenant',
    NEANDER_AUTH_API_KEY: 'fixture-key', NEANDER_AUTH_PROVIDERS: 'password',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    RELAY_RECOVERY_SECRET: 'isolated-relay-recovery-fixture-32-characters',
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
  const password = 'Fictional Relay sign-in password';
  const attempts = [];
  for (let index = 0; index < 12; index++) {
    const account = await addUser('requester');
    const uid = `fixture-${account.id}`;
    await sql`update users set managed_identity=${identity.realm + uid}, password_hash='managed' where id=${account.id}`;
    attempts.push({ account, uid, started: Promise.withResolvers(), release: Promise.withResolvers() });
  }
  const [current, changedPassword, inactiveAccount, inactiveMembership, next, owner, initialReadOwner,
    capacityCandidate,...capacitySlots] = attempts;
  const legacyAccount = await addUser('requester');
  const legacy = {
    account: legacyAccount,
    uid: 'relay-' + createHmac('sha256', process.env.RELAY_QUEUE_SECRET)
      .update('relay:identity:' + legacyAccount.email).digest('hex'),
    started: Promise.withResolvers(),
    release: Promise.withResolvers(),
  };
  await sql`update users set managed_identity = null, password_hash = ${await hashPassword(password)} where id = ${legacyAccount.id}`;
  attempts.push(legacy);
  const {POST:signInRoute}=await import('../app/api/auth/sign-in/route.ts');
  const probe='Fictional incorrect legacy password';
  const checkStarted=Promise.withResolvers();
  const delayedChecks=[];
  const actualScrypt=crypto.scrypt;
  const hashFixture=t.mock.method(crypto,'scrypt',(candidate,...args)=>{
    if(candidate!==probe)return Reflect.apply(actualScrypt,crypto,[candidate,...args]);
    delayedChecks.push(args.at(-1));
    checkStarted.resolve();
  });
  syncBuiltinESMExports();
  const check=()=>signInRoute(new Request('http://localhost:3000/api/auth/sign-in',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({email:legacyAccount.email,password:probe}),
  }));
  const admitted=check();
  try {
    await Promise.race([checkStarted.promise,admitted.then(()=>assert.fail('Expected a pending legacy password check'))]);
    const busy=await check();
    assert.equal(busy.status,429);
    assert.equal(delayedChecks.length,1);
    assert.equal((await getSession(unrelatedToken,companyId)).publicUser.id,requesterId);
  } finally {
    for(const callback of delayedChecks)callback(null,Buffer.alloc(64));
    hashFixture.mock.restore();
    syncBuiltinESMExports();
    await admitted;
  }
  assert.equal((await admitted).status,401);
  const independentAccount = await addUser('requester');
  const independent = {
    account: independentAccount,
    uid: `fixture-${independentAccount.id}`,
    started: Promise.withResolvers(), release: Promise.withResolvers(),
  };
  await sql`update users set managed_identity=${identity.realm + independent.uid}, password_hash='managed' where id=${independentAccount.id}`;
  attempts.push(independent);

  const verification = new AsyncLocalStorage();
  const providerCalls = new Map();
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const attempt = verification.getStore();
    assert.ok(attempt, 'Only admitted attempts should reach the identity provider');
    providerCalls.set(attempt,(providerCalls.get(attempt)??0)+1);
    attempt.started.resolve();
    await attempt.release.promise;
    if (JSON.parse(body).password !== password) {
      return Response.json({ error: { message: 'INVALID_PASSWORD' } }, { status: 400 });
    }
    return Response.json({ idToken: 'fixture-token' });
  });
  t.mock.method(identity.tenant, 'verifyIdToken', async () => {
    const { account, uid } = verification.getStore();
    return { uid, email: account.email, auth_time: Math.floor(Date.now()/1000), firebase: { tenant: identity.tenantId } };
  });
  t.mock.method(identity.tenant, 'getUser', async (uid) => {
    const attempt = attempts.find((entry) => entry.uid === uid);
    assert.ok(attempt, 'Expected a fixture UID');
    const tracking=verification.getStore();
    if(tracking?.transactionStarted){
      tracking.providerReads=(tracking.providerReads??0)+1;
      if(tracking.providerReads===2){
        tracking.transactionStarted.resolve();
        await tracking.releaseTransaction.promise;
      }
    }
    return { email: attempt.account.email, metadata: attempt===legacy&&legacy.providerCreatedAt
      ? {creationTime:legacy.providerCreatedAt.toISOString()} : {} };
  });
  t.mock.method(identity.tenant, 'getUserByEmail', async (email) => {
    assert.equal(email, legacyAccount.email);
    throw Object.assign(new Error('Fixture provider user not found'), { code: 'auth/user-not-found' });
  });
  t.mock.method(identity.tenant, 'createUser', async ({ email }) => {
    assert.equal(email, legacyAccount.email);
    legacy.started.resolve();
    await legacy.release.promise;
    return { uid: legacy.uid, email, metadata: {} };
  });

  const pending = new Map();
  const start = async (attempt) => {
    const result = verification.run(attempt, () => signIn(attempt.account.email, password));
    pending.set(attempt, result);
    await Promise.race([attempt.started.promise, result.then(() => assert.fail('Expected sign-in to reach the identity provider'))]);
  };

  try {
    const { POST: signInRoute } = await import('../app/api/auth/sign-in/route.ts');
    const postLogin = attempt => verification.run(attempt, () => signInRoute(new Request('http://localhost:3000/api/auth/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: attempt.account.email, password }),
    })));
    const invalidAccounts = [current, changedPassword, inactiveAccount, inactiveMembership];
    const invalid = invalidAccounts.map(attempt => verification.run(attempt,
      () => signIn(attempt.account.email, 'Incorrect fictional Relay password')));
    try {
      await Promise.all(invalidAccounts.map(({ started }, index) => Promise.race([
        started.promise, invalid[index].then(() => assert.fail('Expected the fixture provider to hold this password check')),
      ])));
      independent.release.resolve();
      const sameAccount={...current,started:Promise.withResolvers(),release:Promise.withResolvers()};
      sameAccount.release.resolve();
      const awaitingCapacity=postLogin(independent);
      const blocked=await postLogin(sameAccount);
      assert.equal(blocked.status,429);
      assert.equal(blocked.headers.get('set-cookie'),null);
      assert.equal(providerCalls.get(sameAccount),undefined);
      assert.equal(providerCalls.get(independent),undefined);
      current.release.resolve();
      assert.equal(await invalid[0],null);
      const response=await awaitingCapacity;
      assert.equal(response.status,200);
      assert.ok(response.headers.has('set-cookie'));
      assert.equal(providerCalls.get(independent),1);
      const retried=await postLogin(sameAccount);
      assert.equal(retried.status,200);
      assert.ok(retried.headers.has('set-cookie'));
      assert.equal(providerCalls.get(sameAccount),1);
      await sql`delete from sessions where user_id=${current.account.id}`;
    } finally {
      invalidAccounts.forEach(attempt => attempt.release.resolve());
      await Promise.allSettled(invalid);
    }
    assert.deepEqual(await Promise.all(invalid), Array(invalid.length).fill(null));
    invalidAccounts.forEach(attempt => {
      attempt.started = Promise.withResolvers();
      attempt.release = Promise.withResolvers();
    });
    const heldTransactions=capacitySlots.map(attempt=>{
      attempt.transactionStarted=Promise.withResolvers();
      attempt.releaseTransaction=Promise.withResolvers();
      attempt.release.resolve();
      return postLogin(attempt);
    });
    try {
      await Promise.all(capacitySlots.map((attempt,index)=>Promise.race([
        attempt.transactionStarted.promise,
        heldTransactions[index].then(()=>assert.fail('Expected a verified sign-in to hold a transaction')),
      ])));
      capacityCandidate.release.resolve();
      const exhausted=await postLogin(capacityCandidate);
      assert.equal(exhausted.status,429);
      assert.equal(exhausted.headers.get('set-cookie'),null);
      assert.equal((await getSession(unrelatedToken,companyId)).publicUser.id,requesterId);
      capacitySlots[0].releaseTransaction.resolve();
      assert.equal((await heldTransactions[0]).status,200);
      assert.equal((await postLogin(capacityCandidate)).status,200);
    } finally {
      capacitySlots.forEach(attempt=>attempt.releaseTransaction.resolve());
      await Promise.allSettled(heldTransactions);
    }
    await start(current);
    const pool = getSql();
    assert.equal(pool.idleCount, pool.totalCount);

    for (const attempt of [changedPassword, inactiveAccount, inactiveMembership]) {
      await start(attempt);
    }
    assert.equal(pool.idleCount, pool.totalCount);
    assert.equal((await getSession(unrelatedToken, companyId)).publicUser.id, requesterId);

    current.release.resolve();
    const currentSession = await pending.get(current);
    assert.ok(currentSession);
    assert.equal((await getSession(currentSession.token, companyId)).publicUser.id, current.account.id);

    next.release.resolve();
    await sql.begin(async (tx) => {
      await tx`set local idle_in_transaction_session_timeout = '15s'`;
      await tx`select id from users where id = ${next.account.id} for update`;
      await assert.rejects(
        verification.run(next, () => signIn(next.account.email, password)),
        IdentityThrottled,
      );
    });
    assert.equal((await sql`select id from sessions where user_id = ${next.account.id}`).length, 0);
    await start(next);
    const nextSession = await pending.get(next);
    assert.ok(nextSession);
    assert.equal((await getSession(nextSession.token, companyId)).publicUser.id, next.account.id);

    await sql`update users set password_changed_at = password_changed_at + interval '1 second' where id = ${changedPassword.account.id}`;
    const admin = await addUser('admin');
    const adminToken = await createSession(admin.id);
    const { PATCH } = await import('../app/api/people/[userId]/route.ts');
    const deactivate = id => PATCH(new Request(`http://localhost:3000/api/people/${id}?companyId=${companyId}`, {
      method: 'PATCH', headers: { cookie: `relay_session=${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: false }),
    }), { params: Promise.resolve({ userId: id }) });
    const activeSession = await createSession(inactiveAccount.account.id);
    const deactivated = await deactivate(inactiveAccount.account.id);
    assert.equal(deactivated.status, 200, await deactivated.text());
    assert.equal(await getSession(activeSession, companyId), null);
    const generation=await sql`select id from people_audit
      where target_user_id=${inactiveAccount.account.id} and action='account.deactivated'`;
    assert.equal(generation.length,1);
    await sql`update memberships set active = false where user_id = ${inactiveMembership.account.id} and company_id = ${companyId}`;
    for (const attempt of [changedPassword, inactiveAccount, inactiveMembership]) {
      attempt.release.resolve();
      assert.equal(await pending.get(attempt), null);
      const leases = await sql`select revoked_at from sessions where user_id = ${attempt.account.id}`;
      assert.equal(leases.length, attempt === inactiveAccount ? 1 : 0);
      assert.ok(leases.every(lease => lease.revoked_at));
    }

    await sql`update companies set owner_email = ${owner.account.email} where id = ${companyId}`;
    const ownerToken = await createSession(owner.account.id);
    await sql`update sessions set provider_authenticated_at=created_at where token_hash=${tokenDigest(ownerToken)}`;
    assert.equal((await getSession(ownerToken, companyId)).publicUser.id, owner.account.id);
    await start(owner);
    assert.equal(await requestBreakGlassRecovery(companyId), true);
    assert.equal(await getSession(ownerToken, companyId), null);
    owner.release.resolve();
    assert.equal(await pending.get(owner), null);
    const ownerSessions = await sql`select revoked_at from sessions where user_id = ${owner.account.id}`;
    assert.equal(ownerSessions.length, 1);
    assert.ok(ownerSessions[0].revoked_at);

    await sql`update companies set owner_email = ${initialReadOwner.account.email} where id = ${companyId}`;
    const baselineRead = Promise.withResolvers();
    const releaseBaseline = Promise.withResolvers();
    const query = pool.query.bind(pool);
    let capturedBaseline = false;
    const baselineQuery = t.mock.method(pool, 'query', (...args) => {
      if (capturedBaseline || verification.getStore() !== initialReadOwner) return query(...args);
      capturedBaseline = true;
      const [statement] = args;
      assert.match(typeof statement === 'string' ? statement : statement.text, /"people_audit"/);
      // Keep the initial read pending for sign-in while recovery commits on another connection.
      return query(...args).then(async (rows) => {
        baselineRead.resolve();
        await releaseBaseline.promise;
        return rows;
      });
    });
    try {
      const result = verification.run(initialReadOwner, () => signIn(initialReadOwner.account.email, password));
      pending.set(initialReadOwner, result);
      await Promise.race([baselineRead.promise, result.then(() => assert.fail('Expected the account and recovery history read'))]);
      assert.equal(await requestBreakGlassRecovery(companyId), true);
      releaseBaseline.resolve();
      await Promise.race([initialReadOwner.started.promise, result.then(() => assert.fail('Expected managed password verification'))]);
      initialReadOwner.release.resolve();
      assert.equal(await result, null);
      assert.equal((await sql`select id from sessions where user_id = ${initialReadOwner.account.id}`).length, 0);
    } finally {
      releaseBaseline.resolve();
      baselineQuery.mock.restore();
    }

    const legacyCookie=await createSession(legacyAccount.id);
    legacy.providerCreatedAt=new Date(Math.floor(Date.now()/1000)*1000);
    await start(legacy);
    assert.equal(pool.totalCount - pool.idleCount, 1);
    assert.equal((await getSession(unrelatedToken, companyId)).publicUser.id, requesterId);
    legacy.release.resolve();
    const enrolled = await pending.get(legacy);
    assert.ok(enrolled);
    const [linked] = await sql`select managed_identity from users where id = ${legacyAccount.id}`;
    assert.equal(linked.managed_identity, identity.realm + legacy.uid);
    assert.equal((await getSession(enrolled.token, companyId)).publicUser.id, legacyAccount.id);
    const noProviderProof=await createSession(legacyAccount.id);
    const sameSecond=new Date(legacy.providerCreatedAt.getTime()+999);
    await sql`update sessions set created_at=${sameSecond} where token_hash in ${sql([tokenDigest(legacyCookie),tokenDigest(noProviderProof)])}`;
    const {GET:tickets}=await import('../app/api/tickets/route.ts');
    const protectedTickets=token=>tickets(new Request(`http://localhost:3000/api/tickets?companyId=${companyId}`,
      {headers:{cookie:'relay_session='+token}}));
    assert.equal((await protectedTickets(legacyCookie)).status,200);
    assert.equal((await protectedTickets(noProviderProof)).status,401);

    const recoveringOwner = await addUser('admin');
    await sql`update companies set owner_email = ${recoveringOwner.email} where id = ${companyId}`;
    const previousReset = await requestRecovery(recoveringOwner.email);
    assert.ok(previousReset);
    const { POST } = await import('../app/api/auth/recovery/break-glass/route.ts');
    const recoveryRequest = new Request('http://localhost:3000/api/auth/recovery/break-glass', {
      method: 'POST',
      headers: { authorization: `Bearer ${providerEnv.RELAY_RECOVERY_SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({ companyId }),
    });
    const [recoveryResult, deactivationResult] = await Promise.all([POST(recoveryRequest), deactivate(recoveringOwner.id)]);
    assert.equal(recoveryResult.status, 202, await recoveryResult.text());
    assert.equal(deactivationResult.status, 200, await deactivationResult.text());
    const [prior] = await sql`select used_at from recovery_tokens where token_hash = ${tokenDigest(previousReset)}`;
    assert.ok(prior.used_at);
  } finally {
    for (const attempt of attempts) {
      attempt.release.resolve();
    }
    await Promise.allSettled(pending.values());
  }
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); } });
