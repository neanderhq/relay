import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireDatabaseUrl } from './integration-support.mjs';
test('ticket records stay company-scoped and private notes are hidden from requesters', async () => {
  const databaseUrl = requireDatabaseUrl();
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { prepare: false });
  try {
    const suffix = Date.now().toString();
    const [companyA] = await sql`insert into companies (name, slug) values (${`Ticket A ${suffix}`}, ${`ticket-a-${suffix}`}) returning id`;
    const [companyB] = await sql`insert into companies (name, slug) values (${`Ticket B ${suffix}`}, ${`ticket-b-${suffix}`}) returning id`;
    const { hashPassword } = await import('../lib/auth/crypto.ts');
    const [requester] = await sql`insert into users (email, name, password_hash) values (${`requester-${suffix}@example.test`}, 'Requester', ${await hashPassword('correct horse battery staple')}) returning id`;
    const [technician] = await sql`insert into users (email, name, password_hash) values (${`tech-${suffix}@example.test`}, 'Technician', ${await hashPassword('correct horse battery staple')}) returning id`;
    await sql`insert into memberships (user_id, company_id, role) values (${requester.id}, ${companyA.id}, 'requester'), (${technician.id}, ${companyA.id}, 'technician')`;
    const { createTicket, addMessage, getTicket, listTickets } = await import('../lib/tickets/service.ts');
    const ticket = await createTicket(companyA.id, requester.id, 'requester', { type: 'incident', subject: 'Printer unavailable', description: 'The floor printer is offline', impact: 2, urgency: 2 });
    await addMessage(companyA.id, technician.id, 'technician', ticket.id, 'Internal triage', 'private', 'note-1');
    const duplicate = await addMessage(companyA.id, technician.id, 'technician', ticket.id, 'Internal triage', 'private', 'note-1');
    assert.equal(duplicate.id, (await getTicket(companyA.id, technician.id, 'technician', ticket.id)).messages[0].id);
    assert.equal((await getTicket(companyA.id, requester.id, 'requester', ticket.id)).messages.length, 0);
    assert.equal((await listTickets(companyB.id, requester.id, 'requester')).length, 0);
    await sql`delete from companies where id in (${companyA.id}, ${companyB.id})`;
  } finally { await sql.end(); }
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end({ timeout: 5 }); } });
