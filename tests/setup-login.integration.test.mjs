import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { after, test } from 'node:test';
import postgres from 'postgres';
import { chromium } from '@playwright/test';
import { requireDatabaseUrl } from './integration-support.mjs';
import { freePort, waitReady } from '../scripts/test-server.mjs';

import { project, publisherFixture, publisherLink } from './publisher-fixture.mjs';

const publisherEmail = 'first-admin@example.test';
const origin = 'http://localhost';
const children = [];
let browser;

test('first-run setup retries cutoff proof without reusing the publisher link', async (t) => {
  const email = 'first-run-revocation@example.test';
  const sql = postgres(requireDatabaseUrl(), { prepare: false });
  const environment = {
    RELAY_PUBLIC_URL: 'http://localhost',
    RELAY_QUEUE_SECRET: 'fictional-relay-first-run-auth-fixture',
    NEANDER_AUTH_PROJECT_ID: 'demo-relay-isolated-setup',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: 'http://127.0.0.1:7997/cloud/auth/first-publisher',
    NEANDER_AUTH_TENANT_ID: 'relay-fixture-tenant',
    NEANDER_AUTH_API_KEY: 'fictional-setup-key',
    NEANDER_AUTH_PROVIDERS: 'password',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:7997',
  };
  const prior = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(async () => {
    for (const [key,value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await sql`delete from companies where owner_email=${email}`;
    await sql`delete from users where email=${email}`;
    await sql.end();
  });
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { POST: setup } = await import('../app/api/setup/route.ts');
  const { GET: setupStatus } = await import('../app/api/setup/status/route.ts');
  const identity = managedIdentity();
  const cutoff = Math.floor(Date.now()/1000) - 2;
  const uid = 'first-run-revocation-fixture';
  const providerUser = () => ({ uid, email, metadata: {}, tokensValidAfterTime: new Date(cutoff*1000).toISOString() });
  let linkChecks = 0, passwordChecks = 0, freshProof = false;
  t.mock.method(globalThis, 'fetch', async (resource) => {
    const url = String(resource);
    if (url.endsWith('/cloud/auth/first-publisher')) return Response.json({ email });
    if (url.includes(':signInWithEmailLink')) {
      linkChecks += 1;
      return Response.json({ idToken: 'fictional-link-proof' });
    }
    if (url.includes(':signInWithPassword')) {
      passwordChecks += 1;
      return Response.json({ idToken: 'fictional-password-proof' });
    }
    assert.ok(url.includes(':update'));
    return Response.json({ idToken: 'fictional-updated-password-proof' });
  });
  t.mock.method(identity.tenant, 'getUserByEmail', async () => providerUser());
  t.mock.method(identity.tenant, 'getUser', async () => providerUser());
  t.mock.method(identity.tenant, 'verifyIdToken', async (token) => ({
    uid, email, email_verified: true,
    auth_time: token === 'fictional-password-proof' && freshProof && passwordChecks === 2 ? cutoff + 1 : cutoff,
    firebase: { tenant: identity.tenantId },
  }));
  const submit = (code) => setup(new Request(origin+'/api/setup', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ code, email, password: 'Fictional first-run password',
      companyName: 'First Run Relay Revocation Fixture', adminName: 'Fixture administrator', timezone: 'UTC' }),
  }));
  const result = await submit('fictional-publisher-link');
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('set-cookie'), null);
  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: true });
  const [account] = await sql`select count(*)::int as count from users where email=${email}`;
  assert.equal(account.count, 0);
  assert.equal(linkChecks, 1);
  assert.equal(passwordChecks, 2);

  freshProof = true;
  passwordChecks = 0;
  const recovered = await submit('fictional-publisher-link-follow-up');
  assert.equal(recovered.status, 200);
  assert.match(recovered.headers.get('set-cookie'), /^relay_session=/);
  assert.equal(linkChecks, 2);
  assert.equal(passwordChecks, 2);
  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: false });
});

test('fresh database setup, responsive login, and sign-in/out', async (t) => {
  const originalPublicUrl = process.env.RELAY_PUBLIC_URL;
  t.after(() => {
    if (originalPublicUrl === undefined) delete process.env.RELAY_PUBLIC_URL;
    else process.env.RELAY_PUBLIC_URL = originalPublicUrl;
  });
  const databaseUrl = requireDatabaseUrl();
  const sql = postgres(databaseUrl, { prepare: false });
  t.after(async () => {
    await sql`delete from companies where slug like 'first-run-relay-%'`;
    await sql`delete from users where email='first-admin@example.test'`;
    await sql.end();
  });
  const [before] = await sql`select count(*)::int as count from companies`;
  const [usersBefore] = await sql`select count(*)::int as count from users`;
  assert.equal(before.count, 0, 'run against a fresh, isolated migrated PostgreSQL database');

  const { GET: setupStatus } = await import('../app/api/setup/status/route.ts');
  const { POST: setup } = await import('../app/api/setup/route.ts');

  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: true });
  const endpoint = process.env.RELAY_IDENTITY_TEST_EMULATOR_HOST;
  assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
  process.env.FIREBASE_AUTH_EMULATOR_HOST = endpoint;
  const firebase = initializeApp({ projectId: project }, 'relay-first-company');
  const manager = getAuth(firebase).tenantManager();
  const { tenantId } = await manager.createTenant({ displayName:'Relay setup fixture', emailSignInConfig:{ enabled:true, passwordRequired:false } });
  const publisher = await publisherFixture(publisherEmail);
  t.after(async()=>{ publisher.close(); await manager.deleteTenant(tenantId); await deleteApp(firebase); });
  Object.assign(process.env, { NEANDER_AUTH_PROJECT_ID: project, NEANDER_AUTH_TENANT_ID: tenantId,
    NEANDER_AUTH_API_KEY:'relay-fixture-key',NEANDER_AUTH_PROVIDERS:'password',RELAY_PUBLIC_URL:origin });
  const sendLink={action:'send-link',email:publisherEmail};
  const submit=(body, requestOrigin=origin)=>setup(new Request(`${origin}/api/setup`,{method:'POST',
    headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(body)}));
  assert.equal((await submit(sendLink)).status,503);
  assert.equal((await submit(sendLink,'https://attacker.example')).status,403);
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL=publisher.url;
  assert.equal((await submit({...sendLink,email:'not-the-publisher@example.test'})).status,200);
  assert.equal(await publisherLink('not-the-publisher@example.test'),undefined);
  assert.equal((await submit(sendLink)).status,200);
  const code = (await publisherLink(publisherEmail)).oobCode;
  const afterLink = await sql`select (select count(*) from companies)::int as companies, (select count(*) from users)::int as users`;
  assert.deepEqual(afterLink[0], { companies: 0, users: usersBefore.count });

  const port = await freePort();
  const serverOrigin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { stdio: 'ignore', env: { ...process.env, RELAY_PUBLIC_URL: serverOrigin } });
  children.push(child);
  await waitReady(serverOrigin, () => child.exitCode !== null);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 375, height: 844 } });
  const page = await context.newPage();
  await page.goto(serverOrigin);
  const setupLink = page.getByRole('link', { name: 'Set up Relay', exact: true });
  assert.equal(await setupLink.getAttribute('data-slot'), 'button');
  await setupLink.press('Enter');
  await page.getByRole('heading', { name: 'Set up Relay' }).waitFor();
  assert.equal(await page.getByLabel('Email address').getAttribute('data-slot'), 'input');
  assert.match(await page.locator('.authIntro').innerText(), /published with in Neander/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(`${serverOrigin}/login`);
  assert.equal(await page.getByRole('link', { name: 'First time here? Set up Relay' }).count(), 1);
  await page.goto(`${serverOrigin}/setup?oobCode=${code}`);
  await page.getByLabel('Confirm password').waitFor();

  const payload = { code, companyName:'First Run Relay', timezone:'Europe/Rome', adminName:'Relay Admin', email:publisherEmail, password:'secure first run password 12' };
  assert.equal((await submit({...payload,code:'expired'})).status,401);
  assert.equal((await submit({...payload,email:'not-the-publisher@example.test'})).status,403);
  const claims=await Promise.all([submit(payload),submit(payload)]);
  assert.deepEqual(claims.map(response=>response.status).sort(),[200,409]);
  const created=claims.find(response=>response.status===200);
  const setupCookie = created.headers.get('set-cookie');
  assert.match(setupCookie, /^relay_session=[^;]+;.*HttpOnly/);
  const [company] = await sql`select id, name, timezone, owner_email from companies`;
  assert.deepEqual(company, { id: (await created.json()).company.id, name: 'First Run Relay', timezone: 'Europe/Rome', owner_email: 'first-admin@example.test' });
  const [defaultPolicy] = await sql`select name, timezone, targets->'p1'->>'firstResponseSeconds' as p1_response from sla_policies where company_id=${company.id}`;
  assert.deepEqual(defaultPolicy, { name: 'Business hours', timezone: 'Europe/Rome', p1_response: '900' });
  const [identity] = await sql`select u.id, u.email, m.role, m.active from users u join memberships m on m.user_id=u.id where u.email='first-admin@example.test'`;
  assert.deepEqual(identity, { id: identity.id, email: 'first-admin@example.test', role: 'admin', active: true });
  assert.equal((await sql`select count(*)::int as count from sessions where user_id=${identity.id}`)[0].count, 1);
  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: false });

  assert.equal((await submit(payload)).status, 409);

  assert.equal((await sql`select count(*)::int as count from companies`).at(0).count, 1);

  await page.goto(serverOrigin);
  assert.equal(await page.getByRole('link', { name: 'Set up Relay', exact: true }).count(), 0);
  await page.goto(`${serverOrigin}/login`);
  assert.equal(await page.getByRole('heading', { name: 'Welcome back' }).count(), 1);
  assert.equal(await page.getByLabel('Email address').count(), 1);
  assert.equal(await page.getByLabel('Password').count(), 1);
  assert.equal(await page.getByRole('link', { name: 'First time here? Set up Relay' }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true, 'login page should fit a 390px viewport');
  let mockedStatus = 401;
  await page.route('**/api/auth/sign-in', (route) => route.fulfill({ status: mockedStatus, contentType: 'application/json', body: JSON.stringify({ error: 'Invalid credentials' }) }));
  const emailField = page.getByLabel('Email address');
  await emailField.fill('admin@example.test');
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.authError').waitFor();
  assert.match(await page.locator('.authError').innerText(), /email and password/);
  assert.equal(await emailField.inputValue(), 'admin@example.test');
  mockedStatus = 429;
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.authError').waitFor();
  assert.match(await page.locator('.authError').innerText(), /Too many sign-in attempts/);
  assert.equal(await emailField.inputValue(), 'admin@example.test');
  await page.unroute('**/api/auth/sign-in');

  await emailField.fill(payload.email);
  await page.getByLabel('Password').fill(payload.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(serverOrigin);
  await page.goto(serverOrigin);
  assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 1);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
  await context.close();
});

after(async () => {
  if (browser) await browser.close();
  for (const child of children) child.kill('SIGTERM');
  if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); }
});
