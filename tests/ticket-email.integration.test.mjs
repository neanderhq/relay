import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { addMessage, createTicket } from '../lib/tickets/service.ts';
import { createSession } from '../lib/auth/service.ts';
import { companyAddress } from '../lib/mail/service.ts';
import { POST as inboundRoute } from '../app/api/mail/inbound/route.ts';
import { POST as messageRoute } from '../app/api/tickets/[ticketId]/messages/route.ts';
import { GET as ticketRoute } from '../app/api/tickets/[ticketId]/route.ts';
import { POST as archiveRoute } from '../app/api/tickets/[ticketId]/archive/route.ts';

const ticketInput = (subject) => ({ type: 'incident', subject, description: 'Details', impact: 3, urgency: 3 });

test('ticket replies follow requester and inbound email configuration rules', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId } = await fixture(t);
  const managerSession = await createSession(userId);
  const requesterSession = await createSession(requesterId);
  const previousAddress = process.env.MAIL_INBOUND_ADDRESS;
  const previousToken = process.env.MAIL_INGEST_TOKEN;
  process.env.MAIL_INBOUND_ADDRESS = 'relay@example.invalid';
  process.env.MAIL_INGEST_TOKEN = 'mail-array-test-token';
  t.after(() => {
    if (previousAddress === undefined) delete process.env.MAIL_INBOUND_ADDRESS; else process.env.MAIL_INBOUND_ADDRESS = previousAddress;
    if (previousToken === undefined) delete process.env.MAIL_INGEST_TOKEN; else process.env.MAIL_INGEST_TOKEN = previousToken;
  });
  // Snapshot the requester's account and memberships so a failed assertion cannot leak changed access into later tests.
  const snapshotRequester = async () => {
    const [{ active }] = await sql`select active from users where id=${requesterId}`;
    const rows = await sql`select user_id, company_id, role, manager_id, department_id, site_id, group_id, active from memberships where user_id=${requesterId}`;
    return async () => {
      await sql`update users set active=${active} where id=${requesterId}`;
      await sql`delete from memberships where user_id=${requesterId}`;
      for (const row of rows) await sql`insert into memberships ${sql(row)}`;
    };
  };

  await t.test('does not email the requester when that same person replies as staff', async () => {
    const selfTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Requester replied'));
    await addMessage(companyId, requesterId, 'it_manager', selfTicket.id, 'I am replying to my ticket', 'public');
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${selfTicket.id} and kind='ticket_reply'`)[0].n, 0);
  });

  await t.test('requires a valid inbound address before queueing a staff reply', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Missing reply address'));
    for (const address of [undefined, '', 'not-an-address', 'relay @example.invalid']) {
      if (address === undefined) delete process.env.MAIL_INBOUND_ADDRESS;
      else process.env.MAIL_INBOUND_ADDRESS = address;
      await assert.rejects(() => addMessage(companyId, userId, 'it_manager', ticket.id, 'Staff response', 'public'), /Mail configuration error: MAIL_INBOUND_ADDRESS must be a valid email address/);
    }
    process.env.MAIL_INBOUND_ADDRESS = 'relay@example.invalid';
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${ticket.id} and kind='ticket_reply'`)[0].n, 0);
    assert.equal((await sql`select count(*)::int as n from ticket_messages where ticket_id=${ticket.id}`)[0].n, 0);
  });

  await t.test('raises the explicit configuration error when MAIL_INBOUND_ADDRESS is missing', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Missing inbound address'));
    const configuredAddress = process.env.MAIL_INBOUND_ADDRESS;
    delete process.env.MAIL_INBOUND_ADDRESS;
    try {
      await assert.rejects(
        () => addMessage(companyId, userId, 'it_manager', ticket.id, 'Staff response', 'public'),
        { message: 'Mail configuration error: MAIL_INBOUND_ADDRESS must be a valid email address' },
      );
    } finally {
      if (configuredAddress === undefined) delete process.env.MAIL_INBOUND_ADDRESS;
      else process.env.MAIL_INBOUND_ADDRESS = configuredAddress;
    }
  });

  await t.test('keeps route error statuses specific', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Route status distinctions'));
    const messageRequest = (session, body, id = ticket.id) => messageRoute(new Request(`http://localhost/api/tickets/${id}/messages?companyId=${companyId}`, {
      method: 'POST', headers: { cookie: `relay_session=${encodeURIComponent(session)}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ ticketId: id }) });

    const badInput = await messageRequest(managerSession, { body: '' });
    assert.equal(badInput.status, 400, 'ordinary validation errors remain client errors');

    const missing = await ticketRoute(new Request(`http://localhost/api/tickets/00000000-0000-4000-8000-000000000000?companyId=${companyId}`, {
      headers: { cookie: `relay_session=${encodeURIComponent(managerSession)}` },
    }), { params: Promise.resolve({ ticketId: '00000000-0000-4000-8000-000000000000' }) });
    assert.equal(missing.status, 404, 'a missing ticket remains not found');

    const firstArchive = await archiveRoute(new Request(`http://localhost/api/tickets/${ticket.id}/archive?companyId=${companyId}`, {
      method: 'POST', headers: { cookie: `relay_session=${encodeURIComponent(managerSession)}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'Duplicate status check' }),
    }), { params: Promise.resolve({ ticketId: ticket.id }) });
    assert.equal(firstArchive.status, 201, await firstArchive.clone().text());
    const duplicateArchive = await archiveRoute(new Request(`http://localhost/api/tickets/${ticket.id}/archive?companyId=${companyId}`, {
      method: 'POST', headers: { cookie: `relay_session=${encodeURIComponent(managerSession)}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'Duplicate status check' }),
    }), { params: Promise.resolve({ ticketId: ticket.id }) });
    assert.equal(duplicateArchive.status, 409, 'duplicate archives are conflicts');

    const requesterTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Requester archive status'));
    const requesterArchive = await archiveRoute(new Request(`http://localhost/api/tickets/${requesterTicket.id}/archive?companyId=${companyId}`, {
      method: 'POST', headers: { cookie: `relay_session=${encodeURIComponent(requesterSession)}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'Requester attempt' }),
    }), { params: Promise.resolve({ ticketId: requesterTicket.id }) });
    assert.equal(requesterArchive.status, 403, 'requesters cannot archive tickets');

    const configuredAddress = process.env.MAIL_INBOUND_ADDRESS;
    delete process.env.MAIL_INBOUND_ADDRESS;
    try {
      const missingMailConfig = await messageRequest(managerSession, { body: 'Staff response' });
      assert.equal(missingMailConfig.status, 500, 'missing mail configuration is a server error');
    } finally {
      if (configuredAddress === undefined) delete process.env.MAIL_INBOUND_ADDRESS;
      else process.env.MAIL_INBOUND_ADDRESS = configuredAddress;
    }
  });

  await t.test('accepts recipient arrays and ignores malformed entries', async () => {
  const [{ slug }] = await sql`select slug from companies where id=${companyId}`;
  const [{ email }] = await sql`select email from users where id=${requesterId}`;
  const response = await inboundRoute(new Request('http://localhost/api/mail/inbound', {
    method: 'POST',
    headers: { authorization: 'Bearer mail-array-test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ to: ['malformed', companyAddress(slug)], messageId: '<array-recipient@mail>', from: email, subject: 'Array recipient request', text: 'Please help', inReplyTo: '', references: '' }),
  }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.ok((await response.json()).ticketId);

  const invalid = await inboundRoute(new Request('http://localhost/api/mail/inbound', {
    method: 'POST',
    headers: { authorization: 'Bearer mail-array-test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ to: ['malformed', 42], messageId: '<invalid-array@mail>', from: email, subject: 'Invalid recipient', text: 'Please help' }),
  }));
  assert.equal(invalid.status, 400);
  });

  await t.test('does not email inactive requesters', async () => {
    const inactiveTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Inactive requester'));
    const restoreRequester = await snapshotRequester();
    try {
      await sql`update users set active=false where id=${requesterId}`;
      await addMessage(companyId, userId, 'it_manager', inactiveTicket.id, 'Staff response', 'public');
      assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${inactiveTicket.id} and kind='ticket_reply'`)[0].n, 0);
    } finally { await restoreRequester(); }
  });

  await t.test('does not email requesters with inactive company membership', async () => {
    const inactiveMembershipTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Inactive requester membership'));
    const restoreRequester = await snapshotRequester();
    try {
      await sql`update memberships set active=false where company_id=${companyId} and user_id=${requesterId}`;
      await addMessage(companyId, userId, 'it_manager', inactiveMembershipTicket.id, 'Staff response', 'public');
      assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${inactiveMembershipTicket.id} and kind='ticket_reply'`)[0].n, 0);
    } finally { await restoreRequester(); }
  });

  await t.test('does not email requesters who are members only of another company', async () => {
    const foreignMembershipTicket = await createTicket(companyId, requesterId, 'requester', ticketInput('Foreign requester membership'));
    const restoreRequester = await snapshotRequester();
    try {
      await sql`delete from memberships where company_id=${companyId} and user_id=${requesterId}`;
      await sql`insert into memberships (company_id, user_id, role, active) values (${otherCompanyId}, ${requesterId}, 'requester', true)`;
      await addMessage(companyId, userId, 'it_manager', foreignMembershipTicket.id, 'Staff response', 'public');
      assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${foreignMembershipTicket.id} and kind='ticket_reply'`)[0].n, 0);
    } finally { await restoreRequester(); }
  });

  await t.test('restores the requester membership after membership-changing checks', async () => {
    const [user] = await sql`select active from users where id=${requesterId}`;
    assert.equal(user.active, true);
    const rows = await sql`select company_id, role, active from memberships where user_id=${requesterId}`;
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ company_id: companyId, role: 'requester', active: true }]);
  });
});
