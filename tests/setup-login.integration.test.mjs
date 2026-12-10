import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, test } from 'node:test';
import postgres from 'postgres';
import { chromium } from '@playwright/test';
import { requireDatabaseUrl } from './integration-support.mjs';
import { freePort, waitReady } from '../scripts/test-server.mjs';

process.env.COMPANY_SETUP_KEY = 'integration-setup-key-that-is-long-enough';
const origin = 'http://localhost';
const children = [];
let browser;

test('first-run setup stays open when the provider proof meets its revocation cutoff', async (t) => {
  const sql = postgres(requireDatabaseUrl(), { prepare: false });
  const environment = {
    RELAY_PUBLIC_URL: 'http://localhost',
    RELAY_QUEUE_SECRET: 'fictional-relay-first-run-auth-fixture',
    NEANDER_AUTH_PROJECT_ID: 'relay-isolated-setup',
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
    await sql.end();
  });
  const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
  const { POST: setup } = await import('../app/api/setup/route.ts');
  const { GET: setupStatus } = await import('../app/api/setup/status/route.ts');
  const identity = managedIdentity();
  const email = 'first-run-revocation@example.test';
  const cutoff = Math.floor(Date.now()/1000);
  let uid;
  const providerUser = () => ({ uid, email, metadata: {}, tokensValidAfterTime: new Date(cutoff*1000).toISOString() });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ idToken: 'fictional-setup-proof' }));
  t.mock.method(identity.tenant, 'getUserByEmail', async () => { throw Object.assign(new Error('fixture absent'), { code: 'auth/user-not-found' }); });
  t.mock.method(identity.tenant, 'createUser', async input => { uid = input.uid; return providerUser(); });
  t.mock.method(identity.tenant, 'getUser', async () => providerUser());
  t.mock.method(identity.tenant, 'verifyIdToken', async () => ({
    uid, email, auth_time: cutoff, firebase: { tenant: identity.tenantId },
  }));
  const result = await setup(new Request(origin+'/api/setup', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ setupKey: process.env.COMPANY_SETUP_KEY, email, password: 'Fictional first-run password',
      companyName: 'First Run Relay Revocation Fixture', adminName: 'Fixture administrator', timezone: 'UTC' }),
  }));
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('set-cookie'), null);
  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: true });
  const [account] = await sql`select count(*)::int as count from users where email=${email}`;
  assert.equal(account.count, 0);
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
  const originalSetupKey = process.env.COMPANY_SETUP_KEY;
  try {
    process.env.RELAY_PUBLIC_URL = 'https://relay.example.test';
    delete process.env.COMPANY_SETUP_KEY;
    const proxiedUrl = 'http://127.0.0.1:3000/api/setup';
    const publicOriginRequest = await setup(new Request(proxiedUrl, { method: 'POST', headers: { origin: 'https://relay.example.test' }, body: '{}' }));
    assert.equal(publicOriginRequest.status, 503);
    const wrongPublicOriginRequest = await setup(new Request(proxiedUrl, { method: 'POST', headers: { origin: 'https://attacker.example' }, body: '{}' }));
    assert.equal(wrongPublicOriginRequest.status, 403);
  } finally {
    if (originalSetupKey === undefined) delete process.env.COMPANY_SETUP_KEY;
    else process.env.COMPANY_SETUP_KEY = originalSetupKey;
  }

  process.env.RELAY_PUBLIC_URL = origin;
  const noKey = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin }, body: '{}' }));
  assert.equal(noKey.status, 403);
  const afterWrongKey = await sql`select (select count(*) from companies)::int as companies, (select count(*) from users)::int as users`;
  assert.deepEqual(afterWrongKey[0], { companies: 0, users: usersBefore.count });
  const crossOrigin = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin: 'https://attacker.example' }, body: '{}' }));
  assert.equal(crossOrigin.status, 403);

  const originalKey = process.env.COMPANY_SETUP_KEY;
  delete process.env.COMPANY_SETUP_KEY;
  const unavailable = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin }, body: '{}' }));
  assert.equal(unavailable.status, 503);
  process.env.COMPANY_SETUP_KEY = originalKey;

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
  assert.equal(await page.getByLabel('Setup key').getAttribute('data-slot'), 'input');
  assert.match(await page.locator('#setup-key-hint').innerText(), /project owner/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(`${serverOrigin}/login`);
  assert.equal(await page.getByRole('link', { name: 'First time here? Set up Relay' }).count(), 1);
  await page.goto(`${serverOrigin}/setup`);
  assert.equal(await page.getByLabel('Confirm password').count(), 1);

  const payload = { setupKey: originalKey, companyName: 'First Run Relay', timezone: 'Europe/Rome', adminName: 'Relay Admin', email: 'first-admin@example.test', password: 'secure first run password 12' };
  const created = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
  assert.equal(created.status, 200);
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

  const second = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
  assert.equal(second.status, 409);

  const denied = await setup(new Request(`${origin}/api/setup`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, setupKey: 'wrong-key' }) }));
  assert.equal(denied.status, 403);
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
