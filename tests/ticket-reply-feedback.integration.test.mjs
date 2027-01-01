import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { fixture as database } from './integration-support.mjs';
import { createSession } from '../lib/auth/service.ts';
import { freePort, waitReady } from '../scripts/test-server.mjs';

// Real ticket page and browser events; API persistence is a fictional in-memory fixture.
// Only the page's own session is real. Every API request is answered by the fixture.
const notice = 'You have unsaved changes.';
const technician = { id: 'fictional-technician', name: 'Morgan Example' };
const group = { id: 'fictional-group', name: 'Example Support' };
const initialTicket = () => ({
  id: 'fictional-ticket', subject: 'Fictional printer request', description: 'Test-only ticket',
  type: 'incident', priority: 'p3', status: 'open', version: 1, impact: 3, urgency: 3,
  assigneeId: null, groupId: null, assigneeName: null, groupName: null,
  resolution: null, cancellationReason: null, majorIncidentId: null, sla: null,
});

test('ticket reply feedback and explicit Actions saves in the browser', { timeout: 180000 }, async (t) => {
  const token = await createSession((await database(t)).userId);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...process.env, AWS_SCHEDULER_GROUP: '', NEANDER_EMAIL_API_URL: '', RELAY_PUBLIC_URL: origin, NEXT_TELEMETRY_DISABLED: '1' };
  // Exercise the production page without dev HMR repeatedly reloading the fixture.
  await promisify(execFile)(process.execPath, ['node_modules/next/dist/bin/next', 'build'], { env, timeout: 120000 });
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'], env,
  });
  let serverOutput = '';
  child.stdout.on('data', (chunk) => { serverOutput = (serverOutput + chunk).slice(-6000); });
  child.stderr.on('data', (chunk) => { serverOutput = (serverOutput + chunk).slice(-6000); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited;
    }
  });
  try { await waitReady(origin, () => child.exitCode !== null); }
  catch (error) { throw new Error(`Fixture server failed: ${serverOutput}`, { cause: error }); }
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  const pick = async (page, label, option) => {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  async function fixture(subtest, ticket = {}) {
    const context = await browser.newContext();
    await context.addCookies([{ name: 'relay_session', value: token, url: origin }]);
    subtest.after(() => context.close());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    subtest.after(() => assert.deepEqual(errors, [], 'no browser errors'));
    const state = { ticket: { ...initialTicket(), ...ticket }, messages: [], writes: [], failReply: false, failPatch: false, failRefresh: false, holdReply: null };
    await context.route('**/api/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (url.pathname === '/api/tickets' && request.method() === 'GET') return send({ tickets: [{ id: 'fictional-outage', subject: 'Fictional outage', type: 'incident' }], total: 1 });
      if (url.pathname === '/api/me') return send({ user: { id: 'fictional-manager', companyId: 'fictional-company', role: 'it_manager' } });
      if (url.pathname === '/api/tickets/options') return send({ people: [technician], groups: [group] });
      if (url.pathname === '/api/tickets/fictional-ticket/messages' && request.method() === 'POST') {
        const body = request.postDataJSON(); state.writes.push({ method: 'POST', path: url.pathname, body });
        if (state.holdReply) await state.holdReply;
        if (state.failReply) return send({ error: 'Fictional reply failure' }, 503);
        const message = { id: String(state.messages.length + 1), ...body, createdAt: '2026-01-01T00:00:00Z' };
        state.messages.push(message);
        // Like addMessage, replies do not change the ticket's edit version.
        return send({ message }, 201);
      }
      if (url.pathname === '/api/tickets/fictional-ticket') {
        if (request.method() === 'PATCH') {
          const body = request.postDataJSON(); state.writes.push({ method: 'PATCH', path: url.pathname, body });
          if (state.failPatch) return send({ error: 'Fictional ticket failure' }, 409);
          if (body.version !== state.ticket.version) return send({ error: 'Ticket was changed by someone else; reload before retrying' }, 409);
          state.ticket = { ...state.ticket, ...body, version: state.ticket.version + 1 };
          state.ticket.assigneeName = state.ticket.assigneeId === technician.id ? technician.name : null;
          state.ticket.groupName = state.ticket.groupId === group.id ? group.name : null;
          // Real PATCH returns saved fields without the GET's joined names.
          const saved = { ...state.ticket };
          delete saved.assigneeName; delete saved.groupName; delete saved.sla;
          return send({ ticket: saved });
        }
        if (state.failRefresh) return send({ error: 'Fictional refresh failure' }, 503);
        return send({ ticket: state.ticket, messages: state.messages, attachments: [], tasks: [], links: [], children: [] });
      }
      errors.push(`Unexpected API request: ${request.method()} ${url.pathname}`);
      return send({ error: 'Unexpected fixture request' }, 500);
    });
    await page.goto(`${origin}/tickets/fictional-ticket`);
    try {
      await expect(page.getByRole('heading', { name: 'Fictional printer request' })).toBeVisible();
    } catch (error) {
      throw new Error(`Fictional ticket failed to load at ${page.url()}: ${await page.locator('body').innerText()}; browser errors: ${errors.join('; ')}`, { cause: error });
    }
    await expect(page.getByRole('button', { name: 'Save ticket' })).toBeEnabled();
    const composer = page.locator('form').filter({ has: page.getByRole('button', { name: 'Send reply', exact: true }) });
    const actions = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Details', exact: true }) });
    const reminder = actions.getByRole('status');
    const feedback = composer.getByRole('status');
    const reply = async (text = 'Fictional public response') => {
      await composer.getByRole('textbox', { name: 'Reply', exact: true }).fill(text);
      await composer.getByRole('button', { name: 'Send reply' }).click();
      await expect(composer.getByRole('button', { name: 'Send reply' })).toBeEnabled();
    };
    const editAssignment = async () => {
      await pick(page, 'Assignee', technician.name);
      await pick(page, 'Group', group.name);
      await expect(reminder).toHaveText(notice);
    };
    return { page, state, composer, actions, reminder, feedback, reply, editAssignment };
  }

  await t.test('public reply preserves pending assignment; explicit save updates summary and survives reload', async (t) => {
    const { page, state, reminder, feedback, reply, editAssignment } = await fixture(t);
    await editAssignment(); await reply();
    await expect(feedback).toHaveText('Public reply sent.');
    await expect(reminder).toHaveText(notice);
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(page.getByRole('combobox', { name: 'Group', exact: true })).toHaveText(group.name);
    assert.equal(state.ticket.assigneeId, null); assert.equal(state.ticket.groupId, null);
    assert.equal(state.writes.length, 1);
    assert.deepEqual(Object.keys(state.writes[0].body).sort(), ['body', 'idempotencyKey', 'visibility']);
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved as open.' })).toHaveText('Saved as open.');
    await expect(reminder).toBeEmpty();
    assert.equal(state.writes[1].method, 'PATCH');
    assert.equal(state.ticket.assigneeId, technician.id); assert.equal(state.ticket.groupId, group.id);
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(page.getByRole('combobox', { name: 'Group', exact: true })).toHaveText(group.name);
    await expect(reminder).toBeEmpty();
  });

  await t.test('concurrent urgency update conflicts after reply and preserves pending assignment', async (t) => {
    const { page, state, reminder, feedback, reply } = await fixture(t);
    await pick(page, 'Assignee', technician.name);
    const originalVersion = state.ticket.version;
    // Another technician saves urgency while this browser has an unsaved assignee.
    state.ticket = { ...state.ticket, urgency: 2, version: originalVersion + 1 };
    await reply();
    await expect(feedback).toHaveText('Public reply sent.');
    await expect(reminder).toHaveText(notice);
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Ticket was changed by someone else' })).toHaveText('Ticket was changed by someone else; reload before retrying');
    assert.equal(state.writes.at(-1).body.version, originalVersion);
    assert.equal(state.ticket.urgency, 2);
    assert.equal(state.ticket.assigneeId, null);
    assert.equal(state.ticket.version, originalVersion + 1);
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(reminder).toHaveText(notice);
    await expect(page.getByRole('status').filter({ hasText: /sent\.|Saved as/ })).toHaveCount(0);
    // Further edits must not silently adopt the refreshed version either.
    await pick(page, 'Group', group.name);
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('button', { name: 'Save ticket' })).toBeEnabled();
    assert.equal(state.writes.at(-1).body.version, originalVersion);
    assert.equal(state.ticket.urgency, 2);
    assert.equal(state.ticket.groupId, null);
    await pick(page, 'Assignee', 'Unassigned');
    await pick(page, 'Group', 'No group');
    await expect(reminder).toBeEmpty();
  });

  await t.test('reply without edits has no notice and private note has its own feedback', async (t) => {
    const { page, reminder, feedback, reply } = await fixture(t);
    await reply(); await expect(feedback).toHaveText('Public reply sent.'); await expect(reminder).toBeEmpty();
    await pick(page, 'Visibility', 'Private note');
    await reply('Fictional internal note');
    await expect(feedback).toHaveText('Private note saved.'); await expect(reminder).toBeEmpty();
  });

  await t.test('each Actions field warns on effective changes and clears when reverted', async (t) => {
    const { page, reminder } = await fixture(t);
    for (const [label, changed, original] of [['Status', 'Pending', 'Open'], ['Impact', '2 · High', '3 · Normal'], ['Urgency', '2 · High', '3 · Normal'], ['Assignee', technician.name, 'Unassigned'], ['Group', group.name, 'No group']]) {
      await pick(page, label, changed); await expect(reminder).toHaveText(notice);
      await pick(page, label, original); await expect(reminder).toBeEmpty();
    }
    for (const label of ['Resolution']) {
      await page.getByRole('textbox', { name: label, exact: true }).fill('Fictional edit'); await expect(reminder).toHaveText(notice);
      await page.getByRole('textbox', { name: label, exact: true }).fill(''); await expect(reminder).toBeEmpty();
    }
  });

  await t.test('cancelling a service request warns, and switching back leaves the reason out', async (t) => {
    const { page, state, reminder } = await fixture(t, { type: 'service_request' });
    const reason = page.getByRole('textbox', { name: 'Cancellation reason', exact: true });
    await expect(reason).toHaveCount(0);
    await pick(page, 'Status', 'Cancelled'); await reason.fill('Fictional duplicate'); await expect(reminder).toHaveText(notice);
    await pick(page, 'Status', 'Open');
    await expect(reason).toHaveCount(0); await expect(reminder).toBeEmpty();
    await pick(page, 'Status', 'Cancelled'); await expect(reason).toHaveValue('Fictional duplicate');
    await pick(page, 'Status', 'Open');
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved as open.' })).toBeVisible();
    assert.equal('cancellationReason' in state.writes.at(-1).body, false);
  });

  await t.test('a saved assignment offers no blank choice and produces no false warning', async (t) => {
    const { page, state, reminder, editAssignment } = await fixture(t);
    await editAssignment(); await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(reminder).toBeEmpty();
    await page.getByRole('combobox', { name: 'Assignee', exact: true }).click();
    await expect(page.getByRole('option')).toHaveText([technician.name]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect.poll(() => state.writes.length).toBe(2);
    assert.equal(state.ticket.assigneeId, technician.id); assert.equal(state.ticket.groupId, group.id);
  });

  await t.test('linking a major incident keeps unsaved edits, which then save', async (t) => {
    const { page, state, reminder } = await fixture(t);
    await pick(page, 'Urgency', '2 · High');
    await page.getByRole('button', { name: 'Link ticket' }).click();
    const panel = page.getByRole('dialog', { name: 'Link ticket' });
    await pick(page, 'Ticket', 'Fictional outage'); await pick(page, 'Relation', 'Part of this major incident');
    await panel.getByRole('button', { name: 'Link ticket' }).click();
    await expect(panel).toBeHidden();
    await expect(reminder).toHaveText(notice);
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(reminder).toBeEmpty();
    assert.equal(state.ticket.majorIncidentId, 'fictional-outage'); assert.equal(state.ticket.urgency, 2); assert.equal(state.ticket.version, 3);
  });

  await t.test('failed reply clears stale success at attempt start and retains draft and Actions', async (t) => {
    const { page, state, composer, feedback, reminder, reply, editAssignment } = await fixture(t);
    await reply(); await expect(feedback).toHaveText('Public reply sent.');
    await editAssignment(); state.failReply = true;
    const held = Promise.withResolvers(); state.holdReply = held.promise;
    await composer.getByRole('textbox', { name: 'Reply', exact: true }).fill('Keep this fictional draft');
    await composer.getByRole('button', { name: 'Send reply' }).click();
    await expect(feedback).toBeEmpty(); held.resolve();
    await expect(feedback).toContainText('Fictional reply failure');
    await expect(composer.getByRole('textbox', { name: 'Reply', exact: true })).toHaveValue('Keep this fictional draft');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('relay:draft:fictional-manager:fictional-ticket'))).body, 'Keep this fictional draft');
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(page.getByRole('combobox', { name: 'Group', exact: true })).toHaveText(group.name);
    await expect(reminder).toHaveText(notice);
    await expect(page.getByRole('status').filter({ hasText: /sent\.|Saved as/ })).toHaveCount(0);
    assert.equal(state.writes.some((write) => write.method === 'PATCH'), false);
  });

  await t.test('failed ticket PATCH retains pending edits and notice without success', async (t) => {
    const { page, state, reminder, editAssignment, reply } = await fixture(t);
    await reply(); await editAssignment(); state.failPatch = true;
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Fictional ticket failure' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(page.getByRole('combobox', { name: 'Group', exact: true })).toHaveText(group.name);
    await expect(reminder).toHaveText(notice);
    await expect(page.getByRole('status').filter({ hasText: /sent\.|Saved as/ })).toHaveCount(0);
    assert.equal(state.ticket.assigneeId, null); assert.equal(state.ticket.groupId, null);
  });

  await t.test('confirmed PATCH updates summary and baseline even when refresh fails', async (t) => {
    const { page, state, reminder, editAssignment } = await fixture(t);
    await editAssignment(); state.failRefresh = true;
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved as open.' })).toHaveText('Saved as open. Reload to see the latest details.');
    await expect(reminder).toBeEmpty();
    state.failRefresh = false; await page.reload();
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    await expect(reminder).toBeEmpty();
  });

  await t.test('confirmed reply with failed refresh still clears its draft and retains Actions', async (t) => {
    const { page, state, reminder, feedback, composer, reply, editAssignment } = await fixture(t);
    await editAssignment(); state.failRefresh = true; await reply();
    await expect(feedback).toHaveText('Public reply sent. Reload to see the latest details.');
    await expect(composer.getByRole('textbox', { name: 'Reply', exact: true })).toHaveValue('');
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:draft:fictional-manager:fictional-ticket')), null);
    await expect(reminder).toHaveText(notice);
    await expect(page.getByRole('combobox', { name: 'Assignee', exact: true })).toHaveText(technician.name);
    assert.equal(state.messages.length, 1);
  });
});
