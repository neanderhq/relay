import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureStore, resetStore } from '../lib/store.ts';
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

