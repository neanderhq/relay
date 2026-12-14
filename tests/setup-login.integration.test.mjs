import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { after, test } from 'node:test';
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
    await sql`delete from users where email in (${publisherEmail}, 'first-requester@example.test')`;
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
  assert.equal(await page.getByRole('link', { name: 'Set up Relay', exact: true }).count(), 1);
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
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await signOut.waitFor();

  const people = await context.newPage();
  await people.goto(`${serverOrigin}/people`);
  await people.getByRole('heading', { name: 'New directory record' }).waitFor();
  const create = people.getByRole('button', { name: 'Create', exact: true });
  const nameField = people.getByLabel('Name', { exact: true });
  const typeField = people.getByRole('combobox', { name: /^Type\b/ });
  await typeField.selectOption('site');
  await nameField.fill('Fictional field office');

  const directory = await context.newPage();
  await directory.goto(`${serverOrigin}/people`);
  const directoryType = directory.getByRole('combobox', { name: /^Type\b/ });
  const directoryName = directory.getByLabel('Name', { exact: true });
  const sensitive = directory.getByRole('checkbox', { name: /^Sensitive group/ });
  await directoryType.selectOption('group');
  await directoryName.fill('Fictional support group');
  await sensitive.check();
  await directory.getByLabel('Email', { exact: true }).fill('unsent-invitation@example.test');
  const invite = directory.getByRole('button', { name: 'Queue invitation' });

  const { createTicket } = await import('../lib/tickets/service.ts');
  const bulkTicket = await createTicket(company.id, identity.id, 'admin', {
    type: 'incident', subject: 'Fictional printer issue', description: 'The printer stopped responding.', impact: 3, urgency: 3,
  });
  const bulkPath = '/api/tickets/bulk';
  async function openTicketWorkspace(tab) {
    const initialRequests = ['/api/tickets/views', '/api/tickets/options'].map((path) =>
      tab.waitForResponse((response) => new URL(response.url()).pathname === path));
    await tab.goto(`${serverOrigin}/tickets`);
    for (const response of await Promise.all(initialRequests)) assert.equal(response.status(), 200);
  }
  let bulkPosts = 0;
  context.on('request', (request) => {
    if (new URL(request.url()).pathname === bulkPath && request.method() === 'POST') bulkPosts++;
  });
  const bulkTab = await context.newPage();
  await openTicketWorkspace(bulkTab);
  const bulkSelection = bulkTab.getByRole('checkbox', { name: `Select ${bulkTicket.subject}` });
  const bulkResolution = bulkTab.getByRole('textbox', { name: /^Resolution/ });
  const applyBulk = bulkTab.getByRole('button', { name: 'Apply bulk update' });
  await bulkSelection.check();
  await bulkResolution.fill('The replacement printer is ready.');

  const tickets = await context.newPage();
  await openTicketWorkspace(tickets);
  const subjectField = tickets.getByLabel('Subject', { exact: true });
  const detailsField = tickets.getByLabel('Details', { exact: true });
  await subjectField.fill('Unsent request for a monitor');
  await detailsField.fill('The spare monitor needs a stand.');
  const help = await context.newPage();
  await openTicketWorkspace(help);
  const helpResolution = help.getByRole('textbox', { name: /^Resolution/ });
  await helpResolution.fill('Keep the spare printer on this floor.');
  await help.getByLabel('Search articles and visible tickets').fill('Monitor');

  const token = newOpaqueToken();
  await sql`insert into recovery_tokens (user_id, token_hash, expires_at)
    values (${identity.id}, ${tokenDigest(token)}, now() + interval '1 hour')`;
  const resetContext = await browser.newContext();
  const newPassword = 'another secure first run password 34';
  try {
    const reset = await resetContext.newPage();
    await reset.goto(`${serverOrigin}/reset?token=${token}`);
    await reset.getByLabel('New password').fill(newPassword);
    await reset.getByRole('button', { name: 'Reset password' }).click();
    await reset.waitForURL(serverOrigin);
  } finally {
    await resetContext.close();
  }

  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
  await expect(signOut).toHaveCount(0);

  const submitTicket = tickets.getByRole('button', { name: 'Submit ticket' });
  const search = help.getByRole('button', { name: 'Search', exact: true });
  for (const [tab, control, path, method, status] of [
    [people, create, '/api/people', 'POST', 403],
    [directory, invite, '/api/people/invitations', 'POST', 403],
    [tickets, submitTicket, '/api/tickets', 'POST', 401],
    [bulkTab, applyBulk, bulkPath, 'POST', 401],
    [help, search, '/api/help', 'GET', 401],
  ]) {
    const response = tab.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === method);
    await control.click();
    assert.equal((await response).status(), status);
    await tab.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
    await expect(control).toHaveCount(0);
  }
  await expect(people.getByText(publisherEmail)).toHaveCount(0);
  await expect(directoryName).toHaveCount(0);
  await expect(bulkResolution).toHaveCount(0);
  await expect(helpResolution).toHaveCount(0);
  await expect(tickets.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);

  for (const [tab, path, control] of [[people, 'people', create], [tickets, 'tickets', submitTicket]]) {
    await tab.goto(`${serverOrigin}/${path}`);
    await tab.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
    await expect(control).toHaveCount(0);
  }
  await tickets.getByRole('link', { name: 'Sign in', exact: true }).click();
  await tickets.getByLabel('Email address').fill(payload.email);
  await tickets.getByLabel('Password').fill(newPassword);
  await tickets.getByRole('button', { name: 'Sign in' }).click();
  await tickets.waitForURL(serverOrigin);
  await tickets.goto(`${serverOrigin}/tickets`);
  await expect(subjectField).toHaveValue('Unsent request for a monitor');
  await expect(detailsField).toHaveValue('The spare monitor needs a stand.');
  await people.goto(`${serverOrigin}/people`);
  await expect(nameField).toHaveValue('Fictional field office');
  await expect(typeField).toHaveValue('site');
  await directory.goto(`${serverOrigin}/people`);
  await expect(directoryName).toHaveValue('Fictional support group');
  await expect(directoryType).toHaveValue('group');
  await expect(sensitive).toBeChecked();
  await bulkTab.goto(`${serverOrigin}/tickets`);
  await expect(bulkResolution).toHaveValue('The replacement printer is ready.');
  await expect(bulkSelection).not.toBeChecked();
  await expect(applyBulk).toBeDisabled();
  await help.goto(`${serverOrigin}/tickets`);
  await expect(helpResolution).toHaveValue('Keep the spare printer on this floor.');
  assert.equal(bulkPosts, 1, 'signing in again must not replay the rejected bulk update');
  const [storedTicket] = await sql`select status, resolution, version from tickets where id=${bulkTicket.id}`;
  assert.deepEqual(storedTicket, { status: bulkTicket.status, resolution: bulkTicket.resolution, version: bulkTicket.version });
  assert.equal((await sql`select count(*)::int as count from tickets where company_id=${company.id}`)[0].count, 1);
  assert.equal((await sql`select count(*)::int as count from sites where company_id=${company.id} and name='Fictional field office'`)[0].count, 0);

  // A separate requester exercises the actual home link with session loading held open.
  const [requester] = await sql`insert into users (email, name, password_hash)
    values ('first-requester@example.test', 'Relay requester', 'unused-fixture-hash') returning id`;
  await sql`insert into memberships (user_id, company_id, role) values (${requester.id}, ${company.id}, 'requester')`;
  const { createSession } = await import('../lib/auth/service.ts');
  const requesterContext = await browser.newContext({ viewport: { width: 375, height: 650 } });
  try {
    await requesterContext.addCookies([{ name: 'relay_session', value: await createSession(requester.id), url: serverOrigin }]);
    const requesterPage = await requesterContext.newPage();
    await requesterPage.goto(`${serverOrigin}/people`);
    await expect(requesterPage.getByRole('status')).toHaveText('People administration access is required.');
    await expect(requesterPage.getByRole('link', { name: 'Sign in', exact: true })).toHaveCount(0);
    await expect(requesterPage.getByRole('button', { name: 'Create', exact: true })).toHaveCount(0);
    await requesterPage.goto(serverOrigin);
    const session = Promise.withResolvers();
    await requesterPage.route('**/api/me', async (route) => {
      await session.promise;
      await route.continue();
    });
    try {
      await requesterPage.getByRole('link', { name: 'Submit a request', exact: true }).click();
      await requesterPage.waitForURL(`${serverOrigin}/tickets#submit-request`);
      await expect(requesterPage.locator('#submit-request')).toBeAttached();
      await expect(requesterPage.getByRole('button', { name: 'Submit ticket' })).toHaveCount(0);
    } finally {
      session.resolve();
    }
    await expect(requesterPage.locator('#submit-request h2')).toBeInViewport();
    await expect(requesterPage.getByRole('button', { name: 'Submit ticket' })).toBeEnabled();
  } finally {
    await requesterContext.close();
  }

  await page.goto(serverOrigin);
  await signOut.click();
  await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
  await context.close();
});

after(async () => {
  if (browser) await browser.close();
  for (const child of children) child.kill('SIGTERM');
  if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end(); }
});
