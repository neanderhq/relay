import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { fixture } from './integration-support.mjs';
import { freePort, waitReady } from '../scripts/test-server.mjs';
import { createSession } from '../lib/auth/service.ts';
import { createPolicy, getTicketSla, tickSla } from '../lib/sla/service.ts';
import { addMessage, createTicket, getTicket, updateTicket } from '../lib/tickets/service.ts';

test('ticket detail renders the stored SLA completion and active clock states', async (t) => {
  const { sql, companyId, userId, requesterId } = await fixture(t);
  const workingHours = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [String(day), [{ start: '00:00', end: '23:59' }]]));
  const targets = Object.fromEntries(['p1', 'p2', 'p3', 'p4'].map((priority) => [priority, { firstResponseSeconds: 86400, resolutionSeconds: 172800 }]));
  await createPolicy(companyId, 'it_manager', { name: 'Fictional completion policy', timezone: 'UTC', workingHours, targets });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const production = process.env.RELAY_SLA_TEST_PRODUCTION === '1';
  const child = spawn(process.execPath, production ? ['.next/standalone/server.js'] : ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
    stdio: 'ignore', env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1', RELAY_PUBLIC_URL: origin },
  });
  t.after(async () => { if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } });
  await waitReady(origin, () => child.exitCode !== null);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC' });
  const token = await createSession(userId);
  await context.addCookies([{ name: 'relay_session', value: token, url: origin }]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const region = page.getByRole('region', { name: 'SLA targets' });
  const response = region.locator('dl > div').filter({ hasText: /^Response/ });
  const resolution = region.locator('dl > div').filter({ hasText: /^Resolution/ });
  const makeTicket = (subject, type = 'incident') => createTicket(companyId, requesterId, 'requester', { type, subject, description: 'Fictional SLA regression fixture', impact: 2, urgency: 2 });
  const snapshot = async (ticket) => (await getTicketSla(companyId, userId, 'it_manager', ticket.id)).snapshot;
  async function show(ticket) {
    const detail = await getTicket(companyId, userId, 'it_manager', ticket.id);
    const stored = await snapshot(ticket);
    assert.equal(detail.ticket.sla.firstResponseAt, stored.firstResponseAt?.toISOString() ?? null);
    assert.equal(detail.ticket.sla.resolvedAt, stored.resolvedAt?.toISOString() ?? null);
    assert.equal(detail.ticket.sla.responseBreached, stored.responseBreached);
    assert.equal(detail.ticket.sla.resolutionBreached, stored.resolutionBreached);
    await page.goto(`${origin}/tickets/${ticket.id}`);
    await expect(region).toBeVisible();
    return detail.ticket.sla;
  }
  async function completed(row, label, at, breached = false) {
    assert.ok(at);
    await expect(row).toHaveText(`${label}${new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })} · ${breached ? 'Missed' : 'Met'}`);
    await expect(row.locator('time')).toHaveAttribute('datetime', at);
    await expect(row).not.toContainText('due');
  }
  let ticket = await makeTicket('Fictional response lifecycle');
  let firstResponseAt;
  await t.test('before a reply both targets remain active with deadlines', async () => {
    const sla = await show(ticket);
    assert.equal(sla.firstResponseAt, null);
    assert.equal(sla.resolvedAt, null);
    await expect(response).not.toContainText(/Met|Missed/);
    await expect(resolution).not.toContainText(/Met|Missed/);
    await expect(response.locator('time')).toHaveAttribute('datetime', sla.responseDueAt);
    await expect(resolution.locator('time')).toHaveAttribute('datetime', sla.resolutionDueAt);
  });
  await t.test('private notes and requester replies do not complete the response target', async () => {
    await addMessage(companyId, userId, 'it_manager', ticket.id, 'Fictional internal investigation', 'private');
    await addMessage(companyId, requesterId, 'requester', ticket.id, 'Fictional requester update', 'public');
    assert.equal((await show(ticket)).firstResponseAt, null);
    await expect(response).toContainText('Response due');
  });
  await t.test('first qualifying public reply completes only response and keeps its original time', async () => {
    await addMessage(companyId, userId, 'it_manager', ticket.id, 'Fictional public response', 'public');
    firstResponseAt = (await show(ticket)).firstResponseAt;
    await completed(response, 'Response', firstResponseAt);
    await expect(resolution).toContainText('Resolution due');
    await addMessage(companyId, userId, 'it_manager', ticket.id, 'Fictional second response', 'public');
    assert.equal((await show(ticket)).firstResponseAt, firstResponseAt);
  });
  await t.test('an active pause labels only the remaining clock', async () => {
    ticket = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'pending' });
    // The existing engine accrues the previous status on change; tick records the current pause.
    assert.equal((await tickSla()).locked, true);
    assert.equal((await show(ticket)).paused, true);
    await completed(response, 'Response', firstResponseAt);
    await expect(resolution).toContainText('Resolution due');
    await expect(region.getByRole('heading')).toHaveText('SLA · Paused');
  });
  await t.test('resolution shows both completed targets even when the stored pause is true', async () => {
    ticket = await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, status: 'resolved', resolution: 'Fictional repair verified' });
    const sla = await show(ticket);
    assert.equal(sla.paused, true);
    await completed(response, 'Response', firstResponseAt);
    await completed(resolution, 'Resolution', sla.resolvedAt);
    await expect(region).not.toContainText(/Paused|due/);
  });
  await t.test('reopened cycle preserves response completion and resumes only resolution', async () => {
    ticket = await updateTicket(companyId, requesterId, 'requester', ticket.id, { version: ticket.version, status: 'reopened' });
    const sla = await show(ticket);
    assert.equal((await snapshot(ticket)).cycle, 2);
    assert.equal(sla.resolvedAt, null);
    await completed(response, 'Response', firstResponseAt);
    await expect(resolution).toContainText('Resolution due');
    await expect(region.getByRole('heading')).toHaveText('SLA');
  });
  await t.test('late completions and reopened cycles retain recorded breaches', async () => {
    let late = await makeTicket('Fictional late completion');
    await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=86401, resolution_elapsed_seconds=172801 where ticket_id=${late.id}`;
    await addMessage(companyId, userId, 'it_manager', late.id, 'Fictional late reply', 'public');
    late = await updateTicket(companyId, userId, 'it_manager', late.id, { version: late.version, status: 'resolved', resolution: 'Fictional late repair' });
    const sla = await show(late);
    await completed(response, 'Response', sla.firstResponseAt, true);
    await completed(resolution, 'Resolution', sla.resolvedAt, true);
    late = await updateTicket(companyId, requesterId, 'requester', late.id, { version: late.version, status: 'reopened' });
    const reopened = await show(late);
    assert.equal(reopened.firstResponseAt, sla.firstResponseAt);
    assert.equal(reopened.resolvedAt, null);
    await completed(response, 'Response', sla.firstResponseAt, true);
    await expect(resolution).toContainText(/Resolution due.* · Missed/);
  });
  await t.test('resolving without a public reply does not invent a response completion or active clock', async () => {
    let unreplied = await makeTicket('Fictional resolution without reply');
    unreplied = await updateTicket(companyId, userId, 'it_manager', unreplied.id, { version: unreplied.version, status: 'resolved', resolution: 'Fictional repair without reply' });
    const sla = await show(unreplied);
    assert.equal(sla.firstResponseAt, null);
    await expect(response).toHaveText('ResponseNot completed');
    await completed(resolution, 'Resolution', sla.resolvedAt);
    await expect(region).not.toContainText(/Paused|due/);
  });
  for (const replied of [false, true]) {
    for (const breached of [false, true]) {
      await t.test(`cancellation ${replied ? 'after' : 'before'} response preserves ${breached ? 'breached' : 'unbreached'} outcomes without successful resolution`, async () => {
        let cancelled = await makeTicket('Fictional cancelled service request', 'service_request');
        if (breached) await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=86401, resolution_elapsed_seconds=172801 where ticket_id=${cancelled.id}`;
        if (replied) await addMessage(companyId, userId, 'it_manager', cancelled.id, 'Fictional response before cancellation', 'public');
        cancelled = await updateTicket(companyId, requesterId, 'requester', cancelled.id, { version: cancelled.version, status: 'cancelled', cancellationReason: 'Fictional request no longer needed' });
        const sla = await show(cancelled);
        assert.ok(sla.resolvedAt, 'the snapshot records cancellation as a stop timestamp');
        assert.equal(sla.responseBreached, breached);
        assert.equal(sla.resolutionBreached, breached);
        if (replied) await completed(response, 'Response', sla.firstResponseAt, breached);
        else {
          assert.equal(sla.firstResponseAt, null);
          await expect(response).toHaveText(`ResponseNot completed${breached ? ' · Missed' : ''}`);
        }
        await expect(resolution).toHaveText(`ResolutionNot completed${breached ? ' · Missed' : ''}`);
        await expect(region.getByRole('heading')).toHaveText('SLA · Stopped');
        await expect(resolution).not.toContainText('Met');
        await expect(region).not.toContainText(/Paused|due/);
      });
    }
  }
  await t.test('stopped summary fits the existing responsive layout', async () => {
    for (const width of [1440, 1280, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(region).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    assert.deepEqual(errors, []);
  });
});
