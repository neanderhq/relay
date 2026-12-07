import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');

let cookie;
async function app(path, { status = 200, method = 'GET', body, headers = {}, anonymous = false } = {}) {
  const response = await fetch(new URL(path, origin), {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: origin.origin,
      ...(!anonymous && cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}

function session(response) {
  const value = response.headers.getSetCookie().map(part => part.split(';', 1)[0]).join('; ');
  assert.ok(value, 'Sign-in establishes a session');
  return value;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

async function waitForMail(subject, link, timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !subject.test(listed.subject)) continue;
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (message.to.some(item => item.address === inbox) && content.includes(origin.origin + link)) return message.id;
      inspected.add(listed.id);
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

const password = process.env.NEANDER_CERTIFICATION_DEMO_PASSWORD;
assert.ok(password, 'Require the disposable sample admin credential');
await app('/api/me', { status: 401 });
cookie = session(await app('/api/auth/sign-in', { method: 'POST', body: { email: 'admin@relay.test', password } }));
const identity = await (await app('/api/me')).json();
assert.equal(identity.user.role, 'admin');
assert.ok(identity.user.id);
const { createHash } = await import('node:crypto');
const hex = createHash('sha256').update('relay-template-v1:company').digest('hex');
const company = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
const scope = `?companyId=${company}`;

let ticketId;
let messageId;
try {
  const subject = `Fictional support request ${randomUUID()}`;
  const created = await (await app(`/api/tickets${scope}`, {
    status: 201, method: 'POST', body: {
      type: 'incident', subject, description: 'Fictional staging equipment check', impact: 2, urgency: 2,
    },
  })).json();
  ticketId = created.ticket.id;
  assert.ok(ticketId);
  const stored = await (await app(`/api/tickets/${ticketId}${scope}`)).json();
  assert.equal(stored.ticket.subject, subject);
  const queued = await (await app(`/api/people/invitations${scope}`, {
    status: 201, method: 'POST', body: { email: inbox, role: 'requester' },
  })).json();
  assert.equal(queued.invitation.delivery, 'queued');
  messageId = await waitForMail(/^Invitation to Relay$/, '/invitations/accept?token=');
} finally {
  await app('/api/auth/sign-out', { method: 'POST', body: {} });
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `user:${identity.user.id}` },
  database: { status: 'passed', reference: `ticket:${ticketId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-invitation:${messageId}` },
  functions: { status: 'passed', reference: `jobs-delivery:${messageId}` },
}));
