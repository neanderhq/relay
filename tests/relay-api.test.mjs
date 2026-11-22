import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { configureStore, resetStore, readState, mutateState, hashPassword } from '../lib/store.ts';
import { GET, POST } from '../app/api/[[...path]]/route.ts';

let dataDir;
let cookie;
const request = (path, init = {}) => new Request(`http://relay.test/api/${path}`, { ...init, headers: { ...(init.headers || {}), ...(cookie ? { cookie } : {}) } });
const jsonRequest = (path, body, init = {}) => request(path, { ...init, method: init.method || 'POST', headers: { 'content-type': 'application/json', ...(init.headers || {}) }, body: JSON.stringify(body) });
const data = async (response) => response.json();

beforeEach(async () => { dataDir = await mkdtemp(join(tmpdir(), 'relay-api-')); configureStore(dataDir); await resetStore(); cookie = ''; });

test('registration, login, ticket idempotency and reports use real persisted state', async () => {
  const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' }));
  assert.equal(registration.status, 201);
  cookie = registration.headers.get('set-cookie').split(';')[0];
  const first = await POST(jsonRequest('tickets', { subject: 'VPN unavailable', description: 'Cannot connect from home', type: 'incident' }, { headers: { 'idempotency-key': 'vpn-1' } }));
  const second = await POST(jsonRequest('tickets', { subject: 'VPN unavailable', description: 'Cannot connect from home', type: 'incident' }, { headers: { 'idempotency-key': 'vpn-1' } }));
  assert.equal(first.status, 201); assert.equal(second.status, 201); assert.equal((await data(first)).ticket.id, (await data(second)).ticket.id);
  const report = await GET(request('reports')); assert.equal(report.status, 200); assert.equal((await data(report)).open, 1);
});

test('unauthenticated ticket reads are denied and provider-dependent backup is explicit', async () => {
  const denied = await GET(request('tickets')); assert.equal(denied.status, 401);
  const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' }));
  cookie = registration.headers.get('set-cookie').split(';')[0];
  const backup = await POST(jsonRequest('backup', {})); assert.equal(backup.status, 200); assert.equal((await data(backup)).backup.status, 'blocked');
});

test('ticket transitions require resolution evidence and preserve comments', async () => {
  const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' }));
  cookie = registration.headers.get('set-cookie').split(';')[0];
  const created = await data(await POST(jsonRequest('tickets', { subject: 'Printer down', description: 'The third floor printer is offline' })));
  const id = created.ticket.id;
  assert.equal((await POST(jsonRequest(`tickets/${id}/comments`, { body: 'Investigating', visibility: 'private' }))).status, 201);
  assert.equal((await POST(jsonRequest(`tickets/${id}/transition`, { status: 'in_progress' }))).status, 200);
  assert.equal((await POST(jsonRequest(`tickets/${id}/transition`, { status: 'resolved' }))).status, 400);
  assert.equal((await POST(jsonRequest(`tickets/${id}/transition`, { status: 'resolved', resolution: 'Rebooted the print server' }))).status, 200);
  const detail = await data(await GET(request(`tickets/${id}`))); assert.equal(detail.comments.length, 1); assert.equal(detail.ticket.status, 'resolved');
});

test('attachment visibility, SLA pause/resume, CSV validation, and backup checksum are explicit', async () => {
  const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' }));
  cookie = registration.headers.get('set-cookie').split(';')[0];
  const created = await data(await POST(jsonRequest('tickets', { subject: 'Attachment test', description: 'Needs evidence' }))); const id = created.ticket.id;
  const attachment = await POST(jsonRequest(`tickets/${id}/attachments`, { name: 'evidence.txt', mimeType: 'text/plain', dataBase64: Buffer.from('hello').toString('base64'), visibility: 'private' })); assert.equal(attachment.status, 201);
  const detail = await data(await GET(request(`tickets/${id}`))); assert.equal(detail.attachments.length, 1); assert.equal(detail.attachments[0].name, 'evidence.txt'); assert.equal('dataBase64' in detail.attachments[0], false);
  assert.equal((await POST(jsonRequest(`tickets/${id}/sla`, { action: 'pause' }))).status, 200); assert.equal((await POST(jsonRequest(`tickets/${id}/sla`, { action: 'resume' }))).status, 200);
  const badCsv = await POST(jsonRequest('people/import', { csv: 'name,wrong\nA,one', apply: true })); assert.equal(badCsv.status, 422);
  const backup = await data(await POST(jsonRequest('backup', {}))); assert.equal(typeof backup.backup.checksum, 'string'); const state = await readState(); assert.equal(state.backups.length, 1); assert.ok(state.backups[0].snapshot); const attachmentChecksum = state.attachments[0].checksum;
  assert.equal((await POST(jsonRequest('backup/restore', { backupId: backup.backup.id }))).status, 200); assert.equal((await readState()).attachments[0].checksum, attachmentChecksum);
});

test('company and role isolation deny a second company ticket by URL', async () => {
  const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' }));
  cookie = registration.headers.get('set-cookie').split(';')[0];
  const other = await mutateState((state) => { const company = { id: 'co_other', name: 'Other', createdAt: new Date().toISOString(), timezone: 'UTC', workingHours: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] }, holidays: [] }; const user = { id: 'usr_other', companyId: company.id, name: 'Other', email: 'other@example.test', role: 'admin', active: true, passwordHash: hashPassword('correct horse battery staple'), createdAt: new Date().toISOString() }; state.companies.push(company); state.users.push(user); return company.id; });
  const otherTicket = await mutateState((state) => { const ticket = { id: 'tic_other', companyId: other, number: 1001, requesterId: 'usr_other', subject: 'Private', description: 'Private', type: 'incident', status: 'open', priority: 'P3', impact: 'medium', urgency: 'medium', sla: { firstResponseTargetMinutes: 480, resolutionTargetMinutes: 1440, resolutionDueAt: new Date(Date.now() + 86400000).toISOString(), pausedMinutes: 0, breached: false }, tags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; state.tickets.push(ticket); return ticket.id; });
  assert.equal((await GET(request(`tickets/${otherTicket}`))).status, 404);
});

test('local provider adapters complete outbound and inbound email round trips with replay safety', async () => {
  const received = [];
  const server = createServer((req, res) => { let body = ''; req.on('data', (chunk) => { body += chunk; }); req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  process.env.SMTP_URL = `http://127.0.0.1:${port}`;
  process.env.INBOUND_EMAIL_SECRET = 'local-secret';
  try {
    const registration = await POST(jsonRequest('auth/register', { companyName: 'Acme', name: 'Admin', email: 'admin@acme.test', password: 'correct horse battery staple' })); cookie = registration.headers.get('set-cookie').split(';')[0];
    assert.equal((await POST(jsonRequest('people', { name: 'Requester', email: 'requester@acme.test', role: 'requester' }))).status, 201);
    const jobs = await data(await POST(jsonRequest('jobs/run', {}))); assert.equal(jobs.items[0].state, 'succeeded'); assert.equal(received[0].type, 'invitation');
    const inbound = await POST(new Request('http://relay.test/api/inbound/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-inbound-secret': 'local-secret' }, body: JSON.stringify({ from: 'admin@acme.test', subject: 'Mailbox issue', text: 'Please help', messageId: 'msg-1' }) })); const first = await data(inbound); const replay = await data(await POST(new Request('http://relay.test/api/inbound/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-inbound-secret': 'local-secret' }, body: JSON.stringify({ from: 'admin@acme.test', subject: 'Mailbox issue', text: 'Please help', messageId: 'msg-1' }) }))); assert.equal(inbound.status, 201); assert.equal(first.ticket.id, replay.ticket.id);
  } finally { delete process.env.SMTP_URL; delete process.env.INBOUND_EMAIL_SECRET; await new Promise((resolve) => server.close(resolve)); }
});

