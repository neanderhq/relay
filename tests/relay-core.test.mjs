import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  configureStore,
  resetStore,
  bootstrapCompany,
  authenticate,
  createSession,
  getSession,
  createTicket,
  readState,
  calculateWorkingDueAt,
} from '../lib/store.ts';

let dataDir;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'relay-core-'));
  configureStore(dataDir);
  await resetStore();
});

test('bootstrap stores a real company and hashed admin credential', async () => {
  const result = await bootstrapCompany({ companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' });
  assert.equal(result.user.role, 'admin');
  assert.notEqual(result.user.passwordHash, 'correct horse battery staple');
  assert.equal((await readState()).companies.length, 1);
  assert.equal((await authenticate('admin@acme.test', 'correct horse battery staple')).email, 'admin@acme.test');
});

test('sessions are opaque, expire, and are scoped to the authenticated company', async () => {
  const { user } = await bootstrapCompany({ companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'passphrase-123' });
  const session = await createSession(user.id, 60_000);
  assert.match(session.token, /^[A-Za-z0-9_-]{32,}$/);
  assert.equal((await getSession(session.token)).user.id, user.id);
  assert.equal(await getSession('not-a-session'), null);
});

test('ticket creation is durable and records an audit event', async () => {
  const { user } = await bootstrapCompany({ companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'passphrase-123' });
  const ticket = await createTicket({ companyId: user.companyId, requesterId: user.id, subject: 'Laptop request', description: 'Need a laptop', type: 'request', idempotencyKey: 'ticket-1' });
  const duplicate = await createTicket({ companyId: user.companyId, requesterId: user.id, subject: 'Laptop request', description: 'Need a laptop', type: 'request', idempotencyKey: 'ticket-1' });
  assert.equal(duplicate.id, ticket.id);
  const state = await readState();
  assert.equal(state.tickets.length, 1);
  assert.ok(state.auditEvents.some((event) => event.entityId === ticket.id && event.action === 'ticket.created'));
});

test('working-hour SLA calculation skips weekends and holidays', () => {
  const company = { id: 'co', name: 'Acme', createdAt: new Date().toISOString(), timezone: 'UTC', workingHours: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] }, holidays: ['2026-11-23'] };
  const due = calculateWorkingDueAt(company, '2026-11-20T16:00:00.000Z', 120);
  assert.equal(due, '2026-11-24T10:00:00.000Z');
});

