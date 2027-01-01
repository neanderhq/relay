import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import postgres from 'postgres';
import { chromium, expect } from '@playwright/test';
import { newOpaqueToken, tokenDigest } from '../lib/auth/crypto.ts';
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
  t.after(() => context.close());
  const page = await context.newPage();
  await page.bringToFront();
  await page.goto(serverOrigin);
  const setupLink = page.getByRole('link', { name: 'Set up Neander IT Service Desk', exact: true });
  assert.equal(await setupLink.getAttribute('data-slot'), 'button');
  await setupLink.press('Enter');
  await page.getByRole('heading', { name: 'Set up Neander IT Service Desk' }).waitFor();
  assert.equal(await page.getByLabel('Email address').getAttribute('data-slot'), 'input');
  assert.match(await page.locator('.authIntro').innerText(), /published with in Neander/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(`${serverOrigin}/login`);
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Set up Neander IT Service Desk', exact: true }).count(), 1);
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
  assert.deepEqual(await stale.json(), { error: 'Neander IT Service Desk has already been set up' });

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
  assert.equal(await page.getByRole('link', { name: 'Set up Neander IT Service Desk', exact: true }).count(), 0);
  await page.goto(`${serverOrigin}/login`);
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Welcome back' }).count(), 1);
  assert.equal(await page.getByLabel('Email address').count(), 1);
  assert.equal(await page.getByLabel('Password', { exact: true }).count(), 1);
  assert.equal(await page.getByRole('link', { name: 'Set up Neander IT Service Desk', exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true, 'login page should fit a 390px viewport');
  let mockedStatus = 401;
  await page.route('**/api/auth/sign-in', (route) => route.fulfill({ status: mockedStatus, contentType: 'application/json', body: JSON.stringify({ error: 'Invalid credentials' }) }));
  const emailField = page.getByLabel('Email address');
  await emailField.fill('admin@example.test');
  await page.getByLabel('Password', { exact: true }).fill('wrong password');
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

  let password = payload.password;
  const signInLink = page.getByRole('link', { name: 'Sign in', exact: true });
  const accountMenu = page.getByRole('button', { name: /User menu for/ });
  const workspacePrompt = page.getByRole('status').filter({ hasText: 'Sign in to access your company workspace.' });

  const openNavigation = page.getByRole('button', { name: 'Open menu', exact: true });
  async function checkAccountAccess() {
    await expect(openNavigation).toBeVisible();
    await openNavigation.click();
    await expect(accountMenu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(accountMenu).toBeHidden();
  }

  async function signIn() {
    await page.getByLabel('Email address').fill(payload.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
    await page.waitForURL(serverOrigin);
    await page.goto(serverOrigin);
    await checkAccountAccess();
  }

  async function resetElsewhere() {
    const token = newOpaqueToken();
    const nextPassword = `secure fixture password ${randomUUID()}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at)
      values (${identity.id}, ${tokenDigest(token)}, now() + interval '1 hour')`;
    // Use a separate HTTP client so the open page stays in the foreground throughout the reset.
    const response = await fetch(`${serverOrigin}/api/auth/recovery/reset`, {
      method: 'POST',
      headers: { origin: serverOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ token, password: nextPassword }),
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(response.status, 200);
    password = nextPassword;
  }

  function apiResponse(method, path) {
    return page.waitForResponse((response) => response.request().method() === method
      && new URL(response.url()).pathname === path);
  }

  async function submitAfterReset(button, method, path) {
    await expect(button).toBeEnabled();
    const [response, firstRequest] = await Promise.all([
      apiResponse(method, path),
      page.waitForRequest((request) => request.url().startsWith(`${serverOrigin}/api/`)),
      (async () => {
        await resetElsewhere();
        // Keyboard activation submits the actual form without relying on overlapping mobile tap targets.
        await button.press('Enter');
      })(),
    ]);
    assert.equal(`${firstRequest.method()} ${new URL(firstRequest.url()).pathname}`, `${method} ${path}`,
      'The stale form action must reach the API before any session refresh');
    return response.status();
  }

  async function openTickets() {
    const [views, options] = await Promise.all([
      apiResponse('GET', '/api/tickets/views'),
      apiResponse('GET', '/api/tickets/options'),
      page.goto(`${serverOrigin}/tickets`),
    ]);
    assert.equal(views.status(), 200);
    assert.equal(options.status(), 200);
  }

  async function expectWorkspaceSignIn() {
    await expect(accountMenu).toHaveCount(0);
    await expect(workspacePrompt).toBeVisible();
    await expect(workspacePrompt.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  }

  await signIn();
  await t.test('home refreshes on resume and direct visits show the signed-out workspace', async () => {
    await resetElsewhere();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(signInLink).toBeVisible();
    await expect(accountMenu).toHaveCount(0);

    for (const path of ['/people', '/tickets']) {
      await page.goto(`${serverOrigin}${path}`);
      await expectWorkspaceSignIn();
      await expect(page.getByRole('button', { name: /^(Create|Invite person|New ticket)$/ })).toHaveCount(0);
    }
  });

  const { createTicket, updateTicket } = await import('../lib/tickets/service.ts');
  const queued = await createTicket(company.id, identity.id, 'admin', {
    type: 'incident', subject: 'Fictional printer issue', description: 'The printer stopped responding.', impact: 3, urgency: 3,
  });
  const bulkForm = page.getByRole('dialog', { name: /^Update \d+ tickets?$/ });
  const applyBulk = bulkForm.getByRole('button', { name: 'Update', exact: true });
  const openBulk = page.getByRole('group', { name: 'Selected tickets' }).getByRole('button', { name: 'Update', exact: true });
  const openNewTicket = page.getByRole('button', { name: 'New ticket', exact: true });
  async function choose(field, option) {
    await field.press('Enter');
    await page.getByRole('option', { name: option, exact: true }).press('Enter');
  }
  const bulkStatus = bulkForm.getByRole('combobox', { name: 'Status', exact: true });
  const resolution = bulkForm.getByRole('textbox', { name: /^Resolution/ });

  await t.test('denied bulk update hides the queue and preserves unsent drafts', async () => {
    const followup = await createTicket(company.id, identity.id, 'admin', {
      type: 'incident', subject: 'Fictional keyboard issue', description: 'The keyboard stopped responding.', impact: 3, urgency: 3,
    });
    const retainedResolution = 'Replaced the faulty keyboard.';
    await updateTicket(company.id, identity.id, 'admin', followup.id, {
      version: followup.version, status: 'resolved', resolution: retainedResolution,
    });
    await page.goto(`${serverOrigin}/login`);
    await signIn();
    await openTickets();
    const subject = page.getByRole('textbox', { name: 'Subject', exact: true });
    const details = page.getByRole('textbox', { name: 'Details', exact: true });
    const checkbox = page.getByRole('checkbox', { name: `Select ${queued.subject}` });
    await openNewTicket.press('Enter');
    await subject.fill('Unsent request for a monitor');
    await details.fill('The spare monitor needs a stand.');
    await page.keyboard.press('Escape');
    await expect(subject).toHaveCount(0);
    await checkbox.press('Space');
    await expect(checkbox).toBeChecked();
    await openBulk.press('Enter');
    await choose(bulkStatus, 'Resolved');
    await resolution.fill('The replacement printer is ready.');

    assert.equal(await submitAfterReset(applyBulk, 'POST', '/api/tickets/bulk'), 401);
    await expectWorkspaceSignIn();
    await expect(applyBulk).toHaveCount(0);
    await expect(page.getByText(queued.subject, { exact: true })).toHaveCount(0);
    const [stored] = await sql`select status, resolution, version from tickets where id=${queued.id}`;
    assert.deepEqual(stored, { status: queued.status, resolution: queued.resolution, version: queued.version });

    await signInLink.press('Enter');
    await signIn();
    await openTickets();
    await openNewTicket.press('Enter');
    await expect(subject).toHaveValue('Unsent request for a monitor');
    await expect(details).toHaveValue('The spare monitor needs a stand.');
    await page.keyboard.press('Escape');
    await expect(subject).toHaveCount(0);
    await expect(checkbox).not.toBeChecked();
    await expect(openBulk).toHaveCount(0);

    const reuseResolution = bulkForm.getByRole('button', { name: 'Use recovered resolution' });
    await page.getByRole('checkbox', { name: `Select ${followup.subject}` }).press('Space');
    await openBulk.press('Enter');
    await expect(resolution).toHaveValue('');
    await expect(reuseResolution).toBeVisible();
    await choose(bulkStatus, 'Closed');
    const [unrelated] = await Promise.all([apiResponse('POST', '/api/tickets/bulk'), applyBulk.press('Enter')]);
    assert.equal(unrelated.status(), 200);
    assert.deepEqual(unrelated.request().postDataJSON().changes, { status: 'closed' });
    assert.equal((await unrelated.json()).results[0].ok, true);
    const [updated] = await sql`select status, resolution from tickets where id=${followup.id}`;
    assert.deepEqual(updated, { status: 'closed', resolution: retainedResolution });

    await openTickets();
    await checkbox.press('Space');
    await openBulk.press('Enter');
    await expect(resolution).toHaveValue('');
    await reuseResolution.press('Enter');
    await expect(resolution).toHaveValue('The replacement printer is ready.');
  });

  async function openDirectoryForm() {
    await page.getByRole('button', { name: 'More actions', exact: true }).press('Enter');
    await page.getByRole('menuitem', { name: 'New department, site or group', exact: true }).press('Enter');
  }

  await t.test('denied directory creation retries a failed session check and restores the draft for the same user', async () => {
    await page.goto(`${serverOrigin}/login`);
    await signIn();
    await page.goto(`${serverOrigin}/people`);
    const directoryName = page.getByRole('textbox', { name: 'Name', exact: true });
    const directoryType = page.getByRole('combobox', { name: /^Type\b/ });
    const create = page.getByRole('button', { name: 'Create', exact: true });
    await openDirectoryForm();
    await choose(directoryType, 'Site');
    await directoryName.fill('Fictional field office');

    await page.route(`${serverOrigin}/api/me`, (route) => route.fulfill({ status: 503 }), { times: 1 });
    const [session, status] = await Promise.all([
      apiResponse('GET', '/api/me'),
      submitAfterReset(create, 'POST', '/api/people'),
    ]);
    assert.equal(status, 403);
    assert.equal(session.status(), 503);
    await expect(page.getByRole('status').filter({ hasText: 'Unable to check your session.' })).toBeVisible();
    await expect(signInLink).toHaveCount(0);
    await expect(create).toHaveCount(0);
    await expect(directoryName).toHaveCount(0);
    await expect(directoryType).toHaveCount(0);

    const retry = page.getByRole('button', { name: 'Retry session check' });
    const [retried] = await Promise.all([apiResponse('GET', '/api/me'), retry.press('Enter')]);
    assert.equal(retried.status(), 401);
    await expectWorkspaceSignIn();
    await signInLink.press('Enter');
    await signIn();
    await page.goto(`${serverOrigin}/people`);
    await openDirectoryForm();
    await expect(directoryName).toHaveValue('Fictional field office');
    await expect(directoryType).toHaveText('Site');
  });

  await t.test('denied help suggestions hide the form and offer a retry when the session check fails', async () => {
    await page.goto(`${serverOrigin}/login`);
    await signIn();
    await openTickets();
    await openNewTicket.press('Enter');
    const subject = page.getByRole('textbox', { name: 'Subject', exact: true });
    const [found] = await Promise.all([apiResponse('GET', '/api/help'), subject.fill('Printer')]);
    assert.equal(found.status(), 200);

    const finishCheck = Promise.withResolvers();
    await page.route(`${serverOrigin}/api/me`, async (route) => {
      await finishCheck.promise;
      await route.fulfill({ status: 503 });
    }, { times: 1 });
    const [firstSessionCheck] = await Promise.all([
      apiResponse('GET', '/api/me'),
      (async () => {
        try {
          await resetElsewhere();
          const [denied] = await Promise.all([apiResponse('GET', '/api/help'), subject.fill('Printer jam')]);
          assert.equal(denied.status(), 401);
          await expect(page.getByRole('status').filter({ hasText: 'Checking your session…' })).toBeVisible();
          await expect(subject).toHaveCount(0);
          await expect(page.getByRole('link', { name: queued.subject })).toHaveCount(0);
        } finally {
          finishCheck.resolve();
        }
      })(),
    ]);
    assert.equal(firstSessionCheck.status(), 503);
    await expect(page.getByRole('status').filter({ hasText: 'Unable to check your session.' })).toBeVisible();
    await expect(page.getByText('You no longer have access to this company workspace.')).toHaveCount(0);
    await expect(signInLink).toHaveCount(0);
    await expect(subject).toHaveCount(0);

    const retry = page.getByRole('button', { name: 'Retry session check' });
    const [retried] = await Promise.all([apiResponse('GET', '/api/me'), retry.press('Enter')]);
    assert.equal(retried.status(), 401);
    await expectWorkspaceSignIn();
    await expect(subject).toHaveCount(0);
  });

  await page.goto(`${serverOrigin}/login`);
  await signIn();

  await t.test('People detects a later session revocation after retrying a permission check', async () => {
    await sql`update memberships set role='requester' where company_id=${company.id} and user_id=${identity.id}`;
    try {
      const [people] = await Promise.all([apiResponse('GET', '/api/people'), page.goto(`${serverOrigin}/people`)]);
      assert.equal(people.status(), 403);
      const permissions = page.getByRole('status').filter({ hasText: 'People administration access is required.' });
      await expect(permissions).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create', exact: true })).toHaveCount(0);
      await checkAccountAccess();
      await expect(signInLink).toHaveCount(0);

      // Let the initial session lookup succeed and fail the check prompted by the People 403.
      await page.route((url) => url.origin === serverOrigin && url.pathname === '/api/people', async (route) => {
        await page.route(`${serverOrigin}/api/me`, (session) => session.fulfill({ status: 503 }), { times: 1 });
        await route.continue();
      }, { times: 1 });
      await page.reload();
      await expect(page.getByRole('status').filter({ hasText: 'Unable to check your session.' })).toBeVisible();
      const retry = page.getByRole('button', { name: 'Retry session check' });
      const [verified] = await Promise.all([apiResponse('GET', '/api/me'), retry.press('Enter')]);
      assert.equal(verified.status(), 200);
      await expect(permissions).toBeVisible();
      await checkAccountAccess();

      await resetElsewhere();
      const [revoked] = await Promise.all([
        apiResponse('GET', '/api/me'),
        page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ]);
      assert.equal(revoked.status(), 401);
      await expectWorkspaceSignIn();
      await expect(permissions).toHaveCount(0);
    } finally {
      await sql`update memberships set role='admin' where company_id=${company.id} and user_id=${identity.id}`;
    }
  });

  await page.goto(`${serverOrigin}/login`);
  await signIn();

  await t.test('losing one company membership hides its queue while the account stays signed in', async () => {
    await openTickets();
    const ticket = page.getByRole('link', { name: queued.subject });
    await expect(ticket).toBeVisible();
    const [otherCompany] = await sql`insert into companies (name, slug)
      values ('Fictional second company', ${`first-run-relay-secondary-${randomUUID()}`}) returning id`;
    try {
      await sql`insert into memberships (company_id, user_id, role) values (${otherCompany.id}, ${identity.id}, 'requester')`;
      await sql`update memberships set active=false where company_id=${company.id} and user_id=${identity.id}`;

      const [denied, session] = await Promise.all([
        apiResponse('GET', '/api/tickets'),
        page.waitForResponse((response) => response.url() === `${serverOrigin}/api/me` && response.request().method() === 'GET'),
        page.getByRole('searchbox', { name: 'Search tickets', exact: true }).fill('printer'),
      ]);
      assert.equal(denied.status(), 401);
      assert.equal(session.status(), 200);
      assert.equal((await session.json()).user.companyId, otherCompany.id);
      await expect(page.getByRole('status').filter({ hasText: 'You no longer have access to this company workspace.' })).toBeVisible();
      await expect(ticket).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^(New ticket|Save view)$/ })).toHaveCount(0);
      await checkAccountAccess();
      await expect(signInLink).toHaveCount(0);
    } finally {
      await sql`update memberships set active=true where company_id=${company.id} and user_id=${identity.id}`;
      await sql`delete from companies where id=${otherCompany.id}`;
    }
  });

  await t.test('signed-in administration works when draft storage getters throw', async () => {
    await page.addInitScript(() => {
      if (!['/people', '/tickets'].includes(window.location.pathname)) return;
      for (const name of ['sessionStorage', 'localStorage']) {
        Object.defineProperty(window, name, {
          get() { throw new DOMException('Storage access denied', 'SecurityError'); },
        });
      }
    });

    await page.goto(`${serverOrigin}/people`);
    const directoryName = page.getByRole('textbox', { name: 'Name', exact: true });
    const create = page.getByRole('button', { name: 'Create', exact: true });
    // The directory load restores drafts before accepting edits.
    await expect(page.getByRole('table')).toBeVisible();
    await openDirectoryForm();
    await directoryName.fill('Fictional support department');
    await expect(directoryName).toHaveValue('Fictional support department');
    const [directoryResponse] = await Promise.all([apiResponse('POST', '/api/people'), create.press('Enter')]);
    assert.equal(directoryResponse.status(), 201);
    await expect(page.getByRole('status').filter({ hasText: /./ }).first()).toBeVisible();

    await openTickets();
    const subject = page.getByRole('textbox', { name: 'Subject', exact: true });
    const details = page.getByRole('textbox', { name: 'Details', exact: true });
    const submit = page.getByRole('button', { name: 'Submit ticket' });
    const newSubject = 'Fictional headset request';
    await openNewTicket.press('Enter');
    await subject.fill(newSubject);
    await details.fill('A headset is needed for support calls.');
    await expect(subject).toHaveValue(newSubject);
    await expect(details).toHaveValue('A headset is needed for support calls.');
    const [ticketResponse] = await Promise.all([apiResponse('POST', '/api/tickets'), submit.press('Enter')]);
    assert.equal(ticketResponse.status(), 201);
    await expect(subject).toHaveCount(0);
    await openNewTicket.press('Enter');
    await expect(subject).toHaveValue('');
    await expect(details).toHaveValue('');
    await page.keyboard.press('Escape');

    const checkbox = page.getByRole('checkbox', { name: `Select ${newSubject}` });
    await checkbox.press('Space');
    await expect(checkbox).toBeChecked();
    await openBulk.press('Enter');
    await choose(bulkStatus, 'Resolved');
    await resolution.fill('A spare headset was issued.');
    await expect(resolution).toHaveValue('A spare headset was issued.');
    const [bulkResponse] = await Promise.all([apiResponse('POST', '/api/tickets/bulk'), applyBulk.press('Enter')]);
    assert.equal(bulkResponse.status(), 200);
    await expect(bulkForm).toHaveCount(0);
  });

  await page.goto(serverOrigin);
  await openNavigation.click();
  await accountMenu.click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(signInLink).toBeVisible();
});

after(async () => {
  if (browser) await browser.close();
  for (const child of children) child.kill('SIGTERM');
  if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); }
});
