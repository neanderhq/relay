import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { addMessage, createTicket } from '../lib/tickets/service.ts';
import { companyAddress } from '../lib/mail/service.ts';
import { POST as inboundRoute } from '../app/api/mail/inbound/route.ts';

const ticketInput = (subject) => ({ type: 'incident', subject, description: 'Details', impact: 3, urgency: 3 });

test('ticket replies follow requester and inbound email configuration rules', async (t) => {
  const { sql, companyId, userId, requesterId } = await fixture(t);
  const previousAddress = process.env.MAIL_INBOUND_ADDRESS;
  const previousToken = process.env.MAIL_INGEST_TOKEN;
  process.env.MAIL_INBOUND_ADDRESS = 'relay@example.invalid';
  process.env.MAIL_INGEST_TOKEN = 'mail-array-test-token';
  t.after(() => {
    if (previousAddress === undefined) delete process.env.MAIL_INBOUND_ADDRESS; else process.env.MAIL_INBOUND_ADDRESS = previousAddress;
    if (previousToken === undefined) delete process.env.MAIL_INGEST_TOKEN; else process.env.MAIL_INGEST_TOKEN = previousToken;
  });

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
    await sql`update users set active=false where id=${requesterId}`;
    await addMessage(companyId, userId, 'it_manager', inactiveTicket.id, 'Staff response', 'public');
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where ticket_id=${inactiveTicket.id} and kind='ticket_reply'`)[0].n, 0);
  });
});
