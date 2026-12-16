import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import postgres from 'postgres';
import { chromium } from '@playwright/test';
import { requireDatabaseUrl } from './integration-support.mjs';
import { freePort, waitReady } from '../scripts/test-server.mjs';

import { project, publisherFixture, publisherLink } from './publisher-fixture.mjs';

const publisherEmail = 'first-admin@example.test';
const origin = 'http://localhost';
const children = [];
let browser;

function withinDeadline(promise, message) {
  return Promise.race([promise, delay(5000, undefined, { ref: false }).then(() => assert.fail(message))]);
}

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
  const { GET: getDirectory } = await import('../app/api/people/directory/route.ts');
  const { getSql } = await import('../db/client.ts');

  assert.deepEqual(await (await setupStatus()).json(), { setupOpen: true });
  const endpoint = process.env.RELAY_IDENTITY_TEST_EMULATOR_HOST;
  assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
  process.env.FIREBASE_AUTH_EMULATOR_HOST = endpoint;
  const firebase = initializeApp({ projectId: project }, 'relay-first-company');
  const manager = getAuth(firebase).tenantManager();
  const { tenantId } = await manager.createTenant({ displayName:'Relay setup fixture', emailSignInConfig:{ enabled:true, passwordRequired:false } });
  const publisherPaused = Promise.withResolvers();
  const resumePublisher = Promise.withResolvers();
  let pauseNextLookup = false;
  const publisher = await publisherFixture(publisherEmail, () => {
    if (!pauseNextLookup) return;
    pauseNextLookup = false;
    publisherPaused.resolve();
    return resumePublisher.promise;
  });
  t.after(async()=>{ publisher.close(); await manager.deleteTenant(tenantId); await deleteApp(firebase); });
  Object.assign(process.env, { NEANDER_AUTH_PROJECT_ID: project, NEANDER_AUTH_TENANT_ID: tenantId,
    NEANDER_AUTH_API_KEY:'relay-fixture-key',NEANDER_AUTH_PROVIDERS:'password',RELAY_PUBLIC_URL:origin });
  const sendLink={action:'send-link',email:publisherEmail};
  const setupRequest = (body, server, requestOrigin = server) => new Request(`${server}/api/setup`, {
    method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const submit = (body, requestOrigin = origin) => setup(setupRequest(body, origin, requestOrigin));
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
  const nativeContext = await browser.newContext({ javaScriptEnabled: false });
  try {
    const nativePage = await nativeContext.newPage();
    for (const [path, action, button, rejectionStatus] of [
      ['/login', '/api/auth/sign-in', 'Sign in', 415],
      // Setup's no-referrer policy makes Chromium send a null Origin on a native POST.
      ['/setup', '/api/setup', 'Send sign-in link', 403],
    ]) {
      const pageUrl = `${serverOrigin}${path}`;
      const actionUrl = `${serverOrigin}${action}`;
      await nativePage.goto(pageUrl);
      assert.equal(await nativePage.locator('form').getAttribute('method'), 'post', `${path} native form method`);
      await nativePage.getByLabel('Email address').fill('native-form@example.test');
      if (path === '/login') {
        await nativePage.getByLabel('Password', { exact: true }).fill('fictional native password');
      }
      const [response] = await Promise.all([
        nativePage.waitForEvent('response', (result) => {
          const request = result.request();
          return request.isNavigationRequest() && request.frame() === nativePage.mainFrame();
        }),
        nativePage.getByRole('button', { name: button, exact: true }).click(),
      ]);
      assert.equal(response.request().method(), 'POST', `${path} native request method`);
      assert.equal(response.url(), actionUrl, `${path} native request URL`);
      assert.equal(response.status(), rejectionStatus, `${path} rejects native submission`);
      await nativePage.waitForURL(actionUrl);
      await nativePage.goBack();
      assert.equal(nativePage.url(), pageUrl, `${path} previous history URL`);
    }
  } finally {
    await nativeContext.close();
  }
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
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Set up Relay', exact: true }).count(), 1);
  await page.goto(`${serverOrigin}/setup?oobCode=${code}`);
  await page.getByLabel('Confirm password').waitFor();
  assert.equal(await page.locator('form').getAttribute('method'), 'post', 'setup password form method');
  assert.equal(await page.locator('form').getAttribute('action'), '/api/setup', 'setup password form action');

  const payload = { code, companyName:'First Run Relay', timezone:'Europe/Rome', adminName:'Relay Admin', email:publisherEmail, password:'secure first run password 12' };
  assert.equal((await submit({...payload,code:'expired'})).status,401);
  assert.equal((await submit({...payload,email:'not-the-publisher@example.test'})).status,403);

  // A separate database connection holds the provisioning lock throughout the request.
  let waitingClaim;
  try {
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(731904221)`;
      waitingClaim = submit(payload);
      const response = await withinDeadline(waitingClaim, 'Setup must respond while the provisioning lock is held');
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /Another setup request is finishing/);
    });
  } finally {
    await Promise.allSettled([waitingClaim]);
  }

  assert.equal((await submit(sendLink)).status, 200);
  const pausedCode = (await publisherLink(publisherEmail)).oobCode;
  assert.equal((await fetch(setupRequest(sendLink, serverOrigin))).status, 200);
  const winningCode = (await publisherLink(publisherEmail)).oobCode;
  assert.notEqual(pausedCode, winningCode);

  const pool = getSql();
  let acquisitions = 0;
  const countAcquisition = () => { acquisitions++; };
  pauseNextLookup = true;
  const pausedClaim = submit({ ...payload, code: pausedCode, password: 'different fixture password 34' });
  let competingClaim;
  let created;
  try {
    await withinDeadline(publisherPaused.promise, 'Setup must reach publisher verification');
    assert.equal(pool.totalCount - pool.idleCount, 0, 'Publisher lookup must leave the pool idle');

    pool.on('acquire', countAcquisition);
    competingClaim = submit(payload);
    const competing = await withinDeadline(competingClaim, 'The competing claim must finish while the publisher is paused');
    assert.equal(competing.status, 409);
    assert.match((await competing.json()).error, /Another setup request is in progress/);
    assert.equal(acquisitions, 0, 'The rejected claim must never check out a connection');

    const directoryRequest = new Request(`${origin}/api/people/directory?companyId=${randomUUID()}`, {
      headers: { cookie: 'relay_session=unused-fixture-session' },
    });
    const directory = await withinDeadline(getDirectory(directoryRequest), 'The directory session lookup must finish while the publisher is paused');
    assert.equal(directory.status, 401);
    assert.deepEqual(await directory.json(), { error: 'Unauthorized' });
    assert.ok(acquisitions > 0, 'The directory request must exercise the shared pool');
    assert.equal(pool.waitingCount, 0);

    // The Next.js process can finish setup while this process is still verifying its claim.
    created = await fetch(setupRequest({ ...payload, code: winningCode }, serverOrigin), { signal: AbortSignal.timeout(5000) });
    assert.equal(created.status, 200);
  } finally {
    pool.off('acquire', countAcquisition);
    pauseNextLookup = false;
    resumePublisher.resolve();
    await Promise.allSettled([pausedClaim, competingClaim]);
  }
  const stale = await pausedClaim;
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: 'Relay has already been set up' });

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
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Welcome back' }).count(), 1);
  assert.equal(await page.getByLabel('Email address').count(), 1);
  assert.equal(await page.getByLabel('Password').count(), 1);
  assert.equal(await page.getByRole('link', { name: 'Set up Relay', exact: true }).count(), 0);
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
  await page.getByRole('button', { name: /Account menu for/ }).click();
  assert.equal(await page.getByRole('menuitem', { name: 'Sign out' }).count(), 1);
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
  await context.close();
});

after(async () => {
  if (browser) await browser.close();
  for (const child of children) child.kill('SIGTERM');
  if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); }
});
