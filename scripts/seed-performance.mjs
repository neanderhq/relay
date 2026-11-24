import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import postgres from 'postgres';
import { getSql } from '../db/client.ts';
import { queryTickets } from '../lib/tickets/queries.ts';

if (!process.env.DATABASE_URL || process.env.NODE_ENV === 'production' || process.env.RELAY_ALLOW_PERF_SEED !== '1') {
  throw new Error('Set DATABASE_URL and RELAY_ALLOW_PERF_SEED=1 outside production before using this synthetic seed tool.');
}

const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false });
const cleanupRun = process.argv.find((arg) => arg.startsWith('--cleanup='))?.slice('--cleanup='.length);
let appClientUsed = false;

try {
  if (cleanupRun) {
    if (!/^[a-z0-9-]+$/.test(cleanupRun)) throw new Error('Cleanup run ID may contain lowercase letters, digits, and hyphens only.');
    await sql.begin(async (tx) => {
      await tx`delete from companies where slug like ${`perf-${cleanupRun}-%`}`;
      await tx`delete from users where email like ${`perf-${cleanupRun}-%@example.test`}`;
    });
    process.stdout.write(JSON.stringify({ cleanedRun: cleanupRun }) + '\n');
  } else {
    const runId = randomUUID().slice(0, 8);
    const inserted = await sql.begin(async (tx) => {
      const [primary] = await tx`insert into companies(name,slug) values (${'Relay performance ' + runId}, ${`perf-${runId}-primary`}) returning id`;
      const [secondary] = await tx`insert into companies(name,slug) values (${'Relay performance second ' + runId}, ${`perf-${runId}-second`}) returning id`;
      const people = Array.from({ length: 200 }, (_, index) => ({ email: `perf-${runId}-${String(index + 1).padStart(3, '0')}@example.test`, name: `Synthetic Person ${String(index + 1).padStart(3, '0')}`, password_hash: 'synthetic-performance-only' }));
      const users = await tx`insert into users ${tx(people, 'email', 'name', 'password_hash')} returning id, email`;
      const memberships = users.map((user, index) => ({ user_id: user.id, company_id: primary.id, role: index === 0 ? 'admin' : index < 20 ? 'technician' : 'requester' }));
      memberships.push(...users.slice(0, 20).map((user, index) => ({ user_id: user.id, company_id: secondary.id, role: index === 0 ? 'admin' : 'requester' })));
      await tx`insert into memberships ${tx(memberships, 'user_id', 'company_id', 'role')}`;
      const primaryTickets = [];
      for (let owner = 20; owner < users.length; owner += 1) for (let item = 1; item <= 5; item += 1) primaryTickets.push({ company_id: primary.id, type: 'incident', subject: `Synthetic request ${owner}-${item}`, description: `Performance fixture ${runId}`, requester_id: users[owner].id, assignee_id: users[1 + ((owner + item) % 19)].id, impact: 3, urgency: 3, priority: 'p3', status: item === 5 ? 'pending' : 'open' });
      const secondaryTickets = Array.from({ length: 30 }, (_, index) => ({ company_id: secondary.id, type: 'incident', subject: `Other company request ${index + 1}`, description: `Isolation fixture ${runId}`, requester_id: users[index % 20].id, impact: 3, urgency: 3, priority: 'p3', status: 'open' }));
      await tx`insert into tickets ${tx(primaryTickets, 'company_id', 'type', 'subject', 'description', 'requester_id', 'assignee_id', 'impact', 'urgency', 'priority', 'status')}`;
      await tx`insert into tickets ${tx(secondaryTickets, 'company_id', 'type', 'subject', 'description', 'requester_id', 'impact', 'urgency', 'priority', 'status')}`;
      return { primaryCompanyId: primary.id, secondCompanyId: secondary.id, adminId: users[0].id, primaryCount: primaryTickets.length, secondCount: secondaryTickets.length };
    });
    const pageTimings = [];
    appClientUsed = true;
    for (const page of [1, 2, 10, 20]) {
      const started = performance.now();
      const result = await queryTickets(inserted.primaryCompanyId, inserted.adminId, 'admin', { page, pageSize: 25 });
      pageTimings.push({ page, rows: result.tickets.length, total: result.total, milliseconds: Number((performance.now() - started).toFixed(2)) });
      assert.equal(result.total, inserted.primaryCount);
      assert.equal(result.tickets.length, 25);
    }
    const secondCompanyStarted = performance.now();
    const secondCompanyPage = await queryTickets(inserted.secondCompanyId, inserted.adminId, 'admin', { page: 1, pageSize: 25 });
    const secondCompanyMilliseconds = Number((performance.now() - secondCompanyStarted).toFixed(2));
    assert.equal(secondCompanyPage.total, inserted.secondCount);
    assert.equal(secondCompanyPage.tickets.length, 25);
    process.stdout.write(JSON.stringify({ runId, ...inserted, people: 200, primaryPages: pageTimings, secondCompany: { total: secondCompanyPage.total, pageSize: 25, milliseconds: secondCompanyMilliseconds }, cleanup: `RELAY_ALLOW_PERF_SEED=1 node scripts/seed-performance.mjs --cleanup=${runId}` }) + '\n');
  }
} finally {
  if (appClientUsed) await getSql().end({ timeout: 5 });
  await sql.end({ timeout: 5 });
}
