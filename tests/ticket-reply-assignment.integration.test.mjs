import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { setManagedMailEnv } from './managed-mail-fixture.mjs';
import { createTicket } from '../lib/tickets/service.ts';
import { createSession } from '../lib/auth/service.ts';
import { POST as replyRoute } from '../app/api/tickets/[ticketId]/messages/route.ts';
import { GET as detailRoute, PATCH as updateRoute } from '../app/api/tickets/[ticketId]/route.ts';

// Run only with DATABASE_URL pointing to a confirmed disposable, migrated test database.
// All records belong to the isolated fictional companies created/removed by fixture().
test('public reply leaves assignment unchanged until explicit PATCH, then GET reloads saved assignment', async (t) => {
  setManagedMailEnv(t, { NEANDER_EMAIL_API_URL: '', NEANDER_EMAIL_INBOUND_ADDRESS: 'support@example.invalid' });
  const { sql, companyId, userId, requesterId, addUser } = await fixture(t);
  const technician = await addUser('technician', companyId, 'Morgan Example');
  const [group] = await sql`insert into groups (company_id, name) values (${companyId}, 'Example Support') returning id`;
  const ticket = await createTicket(companyId, requesterId, 'requester', {
    type: 'incident', subject: 'Fictional assignment regression', description: 'Isolated test only', impact: 3, urgency: 3,
  });
  const session = await createSession(userId);
  const url = `http://localhost/api/tickets/${ticket.id}?companyId=${companyId}`;
  const params = { params: Promise.resolve({ ticketId: ticket.id }) };
  const headers = { cookie: `relay_session=${encodeURIComponent(session)}`, 'content-type': 'application/json' };
  const reload = async () => {
    const response = await detailRoute(new Request(url, { headers }), params);
    assert.equal(response.status, 200); return (await response.json()).ticket;
  };
  const pending = { assigneeId: technician.id, groupId: group.id };
  const before = await reload();
  assert.equal(before.assigneeId, null); assert.equal(before.groupId, null);
  const reply = await replyRoute(new Request(`http://localhost/api/tickets/${ticket.id}/messages?companyId=${companyId}`, {
    method: 'POST', headers, body: JSON.stringify({ body: 'Fictional public reply', visibility: 'public', idempotencyKey: 'fictional-reply-assignment' }),
  }), params);
  assert.equal(reply.status, 201);
  const afterReply = await reload();
  assert.equal(afterReply.assigneeId, null); assert.equal(afterReply.groupId, null);
  const saved = await updateRoute(new Request(url, {
    method: 'PATCH', headers, body: JSON.stringify({ ...pending, version: afterReply.version }),
  }), params);
  assert.equal(saved.status, 200);
  const confirmed = (await saved.json()).ticket;
  assert.equal(confirmed.assigneeId, technician.id); assert.equal(confirmed.groupId, group.id);
  const reloaded = await reload();
  assert.equal(reloaded.assigneeId, technician.id); assert.equal(reloaded.groupId, group.id);
  assert.equal(reloaded.assigneeName, 'Morgan Example'); assert.equal(reloaded.groupName, 'Example Support');
  const [persisted] = await sql`select assignee_id, group_id from tickets where id=${ticket.id}`;
  assert.equal(persisted.assignee_id, technician.id); assert.equal(persisted.group_id, group.id);
});
