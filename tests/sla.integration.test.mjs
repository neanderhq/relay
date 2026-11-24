import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './integration-support.mjs';
import { createPolicy, getTicketSla, listSlaQueue, enqueueSlaEvent, processSlaEvent, tickSla } from '../lib/sla/service.ts';
import { createTicket, updateTicket, addMessage } from '../lib/tickets/service.ts';
import { unseal } from '../lib/jobs/queue.ts';
process.env.RELAY_QUEUE_SECRET = 'isolated-integration-test-queue-secret-32-characters';

test('PostgreSQL SLA snapshots and tick reminders deduplicate across repeated and concurrent runs', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  const tickWithLock = async (at) => { const deadline = Date.now() + 1000; while (Date.now() < deadline) { const result = await tickSla(at); if (result.locked) return result; await new Promise((resolve) => setTimeout(resolve, 10)); } assert.fail('SLA tick remained locked by another integration fixture for 1 second'); };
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
  const outside = await addUser('technician');
  const [sensitiveGroup] = await sql`insert into groups(company_id,name,sensitive) values(${companyId},'SLA sensitive',true) returning id`;
  await sql`update tickets set group_id=${sensitiveGroup.id} where id=${tickTicket.id}`;
  assert.equal((await listSlaQueue(companyId, outside.id, 'technician')).some((row) => row.ticket.id === tickTicket.id), false);
  await assert.rejects(() => getTicketSla(companyId, outside.id, 'technician', tickTicket.id), /Ticket not found/);
  const now = new Date(Date.now() + 5 * 60_000);
  const concurrent = await Promise.all([tickSla(now), tickSla(now)]);
  assert.ok(concurrent.some((result) => result.locked), 'one concurrent SLA tick should acquire the lock');
  let remindersCreated = concurrent.reduce((sum, result) => sum + result.reminders, 0);
  assert.ok(remindersCreated > 0, 'the lock-owning concurrent tick should create reminders');
  const [{ tickEventCount, uniqueCount }] = await sql`
    select count(*)::int as "tickEventCount", count(distinct event_key)::int as "uniqueCount"
    from sla_events where company_id = ${companyId} and ticket_id = ${tickTicket.id}
  `;
  assert.equal(tickEventCount, 2);
  assert.equal(remindersCreated, tickEventCount);
  assert.equal(uniqueCount, tickEventCount);
  const repeated = await tickWithLock(now);
  assert.equal(repeated.reminders, 0);

  const stoppedResponse = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Stopped response clock', description: 'Already answered', impact: 2, urgency: 2 });
  await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=90,first_response_target_seconds=100,first_response_at=${now.toISOString()},last_calculated_at=${now.toISOString()} where ticket_id=${stoppedResponse.id}`;
  await tickWithLock(now);
  assert.equal((await sql`select count(*)::int as n from sla_events where ticket_id=${stoppedResponse.id} and event_type like 'sla.response.%'`)[0].n, 0);
  const resolved = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Resolved clock', description: 'Resolved', impact: 2, urgency: 2 });
  await sql`update tickets set status='resolved' where id=${resolved.id}`;
  await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=90,first_response_target_seconds=100,last_calculated_at=${now.toISOString()} where ticket_id=${resolved.id}`;
  await tickWithLock(now);
  assert.equal((await sql`select count(*)::int as n from sla_events where ticket_id=${resolved.id} and event_type like 'sla.response.%'`)[0].n, 0);
  const reopened = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Reopened response', description: 'Response clock is one per ticket', impact: 2, urgency: 2 });
  await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=90,first_response_target_seconds=100,first_response_at=null,cycle=2,last_calculated_at=${now.toISOString()} where ticket_id=${reopened.id}`;
  await sql`insert into sla_events(company_id,ticket_id,snapshot_id,event_type,due_at,event_key,details) select ${companyId},${reopened.id},id,'sla.response.75',${now.toISOString()},${`sla:${reopened.id}:response:75:1`},'{}'::jsonb from ticket_sla_snapshots where ticket_id=${reopened.id}`;
  await tickWithLock(now);
  assert.equal((await sql`select count(*)::int as n from sla_events where ticket_id=${reopened.id} and event_key like '%response:%:2'`)[0].n, 0);
  assert.equal((await sql`select count(*)::int as n from sla_events where ticket_id=${reopened.id} and event_key=${`sla:${reopened.id}:response:75:1`}`)[0].n, 1);

  const deliveryTicket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'SLA delivery', description: 'Queue reminders', impact: 2, urgency: 2 });
  const deliveryTech = await addUser('technician');
  await updateTicket(companyId, userId, 'it_manager', deliveryTicket.id, { version: deliveryTicket.version, assigneeId: deliveryTech.id });
  const deliveryNow = new Date(Date.now() + 6 * 60_000);
  await tickWithLock(deliveryNow);
  const jobsAfterFirstTick = await sql`select event_key,payload from delivery_jobs where company_id=${companyId} and event_key like ${`sla:${deliveryTicket.id}:%`}`;
  const expectedDeliveryKeys = [`sla:${deliveryTicket.id}:response:75:1`, `sla:${deliveryTicket.id}:response:100:1`];
  const [{ eventCount }] = await sql`select count(*)::int as "eventCount" from sla_events where ticket_id=${deliveryTicket.id}`;
  assert.equal(eventCount, expectedDeliveryKeys.length);
  assert.equal(jobsAfterFirstTick.length, 2);
  assert.ok(jobsAfterFirstTick.length > 0);
  assert.deepEqual(jobsAfterFirstTick.map((job) => job.event_key).sort(), expectedDeliveryKeys.sort());
  assert.equal(new Set(jobsAfterFirstTick.map((job) => job.event_key)).size, jobsAfterFirstTick.length);
  const [{ email: managerEmail }] = await sql`select email from users where id=${userId}`;
  assert.equal(unseal(jobsAfterFirstTick.find((job) => job.event_key === `sla:${deliveryTicket.id}:response:75:1`).payload).email, deliveryTech.email);
  assert.equal(unseal(jobsAfterFirstTick.find((job) => job.event_key === `sla:${deliveryTicket.id}:response:100:1`).payload).email, managerEmail);
  await tickWithLock(deliveryNow);
  const jobsAfterSecondTick = await sql`select event_key from delivery_jobs where company_id=${companyId} and event_key like ${`sla:${deliveryTicket.id}:%`}`;
  assert.equal(jobsAfterSecondTick.length, jobsAfterFirstTick.length);
  assert.deepEqual(jobsAfterSecondTick.map((job) => job.event_key).sort(), expectedDeliveryKeys.sort());

  const unassigned = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Unassigned SLA delivery', description: 'Manager fallback', impact: 2, urgency: 2 });
  await sql`update ticket_sla_snapshots set first_response_elapsed_seconds=90,first_response_target_seconds=100,last_calculated_at=${deliveryNow.toISOString()} where ticket_id=${unassigned.id}`;
  await tickSla(new Date(deliveryNow.getTime() + 20_000));
  const [fallbackJob] = await sql`select payload from delivery_jobs where company_id=${companyId} and event_key=${`sla:${unassigned.id}:response:75:1`}`;
  assert.equal(unseal(fallbackJob.payload).email, managerEmail);

  const racing = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'SLA lock race', description: 'Reopen under lock', impact: 2, urgency: 2 });
  const secondOpen = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'SLA skip locked', description: 'Keep its snapshot unchanged', impact: 2, urgency: 2 });
  const resolvedAt = new Date();
  await sql`update tickets set status='resolved',resolved_at=${resolvedAt.toISOString()} where id=${racing.id}`;
  await sql`update ticket_sla_snapshots set resolved_at=${resolvedAt.toISOString()} where ticket_id=${racing.id}`;
  const [secondSnapshotBefore] = await sql`select last_calculated_at from ticket_sla_snapshots where ticket_id=${secondOpen.id}`;
  let unlock; let locked;
  const gate = new Promise((resolve) => { unlock = resolve; });
  const didLock = new Promise((resolve) => { locked = resolve; });
  const transaction = sql.begin(async (tx) => { await tx`select id from tickets where id=${racing.id} for update`; await tx`select id from ticket_sla_snapshots where ticket_id=${racing.id} for update`; await tx`select id from tickets where id=${secondOpen.id} for update`; await tx`update tickets set status='reopened',resolved_at=null where id=${racing.id}`; await tx`update ticket_sla_snapshots set cycle=2,resolved_at=null where ticket_id=${racing.id}`; locked(); await gate; });
  await didLock;
  let timer; let tickResult; let tickFailure;
  try { tickResult = await Promise.race([tickWithLock(new Date(Date.now() + 60_000)), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('tick blocked')), 5000); })]); assert.equal(tickResult.locked, true); }
  catch (error) { tickFailure = error; }
  finally { clearTimeout(timer); unlock(); }
  await transaction; if (tickFailure) throw tickFailure;
  assert.equal((await getTicketSla(companyId, userId, 'it_manager', racing.id)).snapshot.resolvedAt, null);
  assert.equal(new Date((await sql`select last_calculated_at from ticket_sla_snapshots where ticket_id=${secondOpen.id}`)[0].last_calculated_at).getTime(), new Date(secondSnapshotBefore.last_calculated_at).getTime());
});
