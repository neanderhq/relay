import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './integration-support.mjs';
import { createPolicy, getTicketSla, enqueueSlaEvent, processSlaEvent } from '../lib/sla/service.ts';
import { createTicket, updateTicket, addMessage } from '../lib/tickets/service.ts';

test('PostgreSQL SLA snapshots survive reassignment and events deduplicate', { skip: !process.env.DATABASE_URL }, async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId } = await fixture(t);
  await createPolicy(companyId, 'it_manager', { name: 'CI policy', timezone: 'Europe/Rome' });
  const ticket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'SLA incident', description: 'Service unavailable', impact: 2, urgency: 2 });
  const before = (await getTicketSla(companyId, userId, 'it_manager', ticket.id)).snapshot;
  await updateTicket(companyId, userId, 'it_manager', ticket.id, { version: ticket.version, assigneeId: userId });
  const assigned = (await getTicketSla(companyId, userId, 'it_manager', ticket.id)).snapshot;
  assert.equal(assigned.id, before.id);
  assert.equal(assigned.firstResponseElapsedSeconds, before.firstResponseElapsedSeconds);
  await addMessage(companyId, userId, 'it_manager', ticket.id, 'Internal investigation', 'private', 'private-ci');
  assert.equal((await getTicketSla(companyId, userId, 'it_manager', ticket.id)).snapshot.firstResponseAt, null);
  await addMessage(companyId, userId, 'it_manager', ticket.id, 'We are investigating', 'public', 'public-ci');
  assert.ok((await getTicketSla(companyId, userId, 'it_manager', ticket.id)).snapshot.firstResponseAt);
  await assert.rejects(() => getTicketSla(otherCompanyId, userId, 'it_manager', ticket.id), /Ticket not found/);
  const [event] = await enqueueSlaEvent(companyId, ticket.id, before.id, 'reminder', new Date(), 'ci-reminder');
  assert.equal((await enqueueSlaEvent(companyId, ticket.id, before.id, 'reminder', new Date(), 'ci-reminder')).length, 0);
  assert.equal(await processSlaEvent(otherCompanyId, event.id), null);
  assert.equal((await processSlaEvent(companyId, event.id)).status, 'processed');
  assert.equal(await processSlaEvent(companyId, event.id), null);
  const [{ count }] = await sql`select count(*)::int as count from sla_events where company_id = ${companyId}`;
  assert.equal(count, 1);
});
