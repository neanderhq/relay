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

const seen = new Set((await mailbox('/messages'))['hydra:member'].map(message => message.id));
await app('/api/setup', { method: 'POST', body: { action: 'send-link', email: inbox } });
const deadline = Date.now() + 150_000;
let code;
while (!code && Date.now() < deadline) {
  for (const listed of (await mailbox('/messages'))['hydra:member']) {
    if (seen.has(listed.id)) continue;
    const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
    seen.add(listed.id);
    if (!message.to.some(item => item.address === inbox)) continue;
    for (const raw of message.text?.match(/https:\/\/[^\s<>]+/g) || []) {
      const url = URL.parse(raw);
      const link = url && URL.parse(url.searchParams.get('link') ?? raw);
      const next = link && URL.parse(link.searchParams.get('continueUrl') ?? '');
      if (next?.origin !== origin.origin || next.pathname !== '/setup') continue;
      code = link.searchParams.get('oobCode');
      if (code) break;
    }
    if (code) break;
  }
  if (!code) await pause(3_000);
}
assert.ok(code, 'The verified publisher receives the staging sign-in link');
await app('/api/me', { status: 401 });
const claim = await app('/api/setup', { method: 'POST', body: {
  adminName: 'Fictional Relay administrator', companyName: 'Fictional staging IT team', timezone: 'UTC',
  email: inbox, password: `Relay-${randomUUID()}`, code,
} });
cookie = session(claim);
const { company: { id: company } } = await claim.json();
const identity = await (await app('/api/me')).json();
assert.equal(identity.user.role, 'admin');
assert.ok(identity.user.id);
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
  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    async function createActor(role, name, groupId) {
      const credentials = { email: `relay-${role}-${randomUUID()}@example.test`, password: `Relay-${randomUUID()}` };
      const response = await app(`/api/people${scope}`, {
        method: 'POST', status: 201, body: { ...credentials, name, role, groupId },
      });
      return { credentials, person: (await response.json()).person };
    }
    const group = await (await app(`/api/people${scope}`, {
      method: 'POST', status: 201, body: { type: 'group', name: 'Service Desk' },
    })).json();
    const technicianName = 'Fictional Relay technician';
    const technician = await createActor('technician', technicianName, group.id);
    const requester = await createActor('requester', 'Fictional Relay requester');
    const requesterSession = await app('/api/auth/sign-in', { method: 'POST', body: requester.credentials, anonymous: true });
    const { verifyBrowser } = await import('/certification-browser/probe.mjs');
    const { verifyRequesterIntake, verifyResolutionSummary, verifyServiceRequestAssignment } = await import('/clone-browser.mjs');
    await verifyBrowser({ origin: origin.origin, cookie: session(requesterSession), scenario: 'ticket-intake-and-details' },
      async (page, check) => {
        await verifyRequesterIntake(page, check, { origin: origin.origin });
        await verifyResolutionSummary(page, check, {
          origin: origin.origin, companyId: company, technician: technician.credentials,
        });
        await verifyServiceRequestAssignment(page, check, {
          origin: origin.origin, technician: technician.credentials,
          technicianId: technician.person.id, technicianName, groupId: group.id, groupName: group.name,
          enableRouting: () => app(`/api/sla/routing${scope}`, {
            method: 'POST', status: 201,
            body: { name: 'Fictional normal-priority routing', priority: 'p3', targetAssigneeId: technician.person.id },
          }),
        });
      });
  }
  const queued = await (await app(`/api/people/invitations${scope}`, {
    status: 201, method: 'POST', body: { email: inbox, role: 'requester' },
  })).json();
  assert.equal(queued.invitation.delivery, 'queued');
  messageId = await waitForMail(/^Invitation to Neander IT Service Desk$/, '/invitations/accept?token=');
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
