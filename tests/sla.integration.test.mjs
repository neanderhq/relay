import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './integration-support.mjs';
import { createPolicy, getTicketSla, enqueueSlaEvent, processSlaEvent, tickSla } from '../lib/sla/service.ts';
import { createTicket, updateTicket, addMessage } from '../lib/tickets/service.ts';
process.env.RELAY_QUEUE_SECRET = 'isolated-sla-integration-test-queue-secret-32-characters';

test('PostgreSQL SLA snapshots and tick reminders deduplicate across repeated and concurrent runs', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId } = await fixture(t);
  const workingHours = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [String(day), [{ start: '00:00', end: '23:59' }]]));
  const targets = Object.fromEntries(['p1', 'p2', 'p3', 'p4'].map((priority) => [priority, { firstResponseSeconds: 1, resolutionSeconds: 864000 }]));
  await createPolicy(companyId, 'it_manager', { name: 'CI policy', timezone: 'Europe/Rome', targets, workingHours });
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

  const tickTicket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Tick dedupe', description: 'Verify reminder dedupe', impact: 2, urgency: 2 });
  const now = new Date(Date.now() + 5 * 60_000);
  const concurrent = await Promise.all([tickSla(now), tickSla(now)]);
  const remindersCreated = concurrent.reduce((sum, result) => sum + result.reminders, 0);
  assert.ok(remindersCreated > 0);
  const [{ tickEventCount, uniqueCount }] = await sql`
    select count(*)::int as "tickEventCount", count(distinct event_key)::int as "uniqueCount"
    from sla_events where company_id = ${companyId} and ticket_id = ${tickTicket.id}
  `;
  assert.equal(tickEventCount, remindersCreated);
  assert.equal(uniqueCount, tickEventCount);
  const repeated = await tickSla(now);
  assert.equal(repeated.reminders, 0);
});
