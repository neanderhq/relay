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
      const people = Array.from({ length: 300 }, (_, index) => ({ email: `perf-${runId}-${String(index + 1).padStart(3, '0')}@example.test`, name: `Synthetic Person ${String(index + 1).padStart(3, '0')}`, password_hash: 'synthetic-performance-only' }));
      const users = await tx`insert into users ${tx(people, 'email', 'name', 'password_hash')} returning id, email`;
      const memberships = users.map((user, index) => ({ user_id: user.id, company_id: primary.id, role: index === 0 ? 'admin' : index < 20 ? 'technician' : 'requester' }));
      memberships.push(...users.slice(0, 20).map((user, index) => ({ user_id: user.id, company_id: secondary.id, role: index === 0 ? 'admin' : 'requester' })));
      await tx`insert into memberships ${tx(memberships, 'user_id', 'company_id', 'role')}`;
      const primaryTickets = [];
      for (let owner = 20; owner < users.length; owner += 1) for (let item = 1; item <= 5; item += 1) primaryTickets.push({ company_id: primary.id, type: 'incident', subject: `Synthetic request ${owner}-${item}`, description: `Performance fixture ${runId}`, requester_id: users[owner].id, assignee_id: users[1 + ((owner + item) % 19)].id, impact: 3, urgency: 3, priority: 'p3', status: item === 5 ? 'pending' : 'open' });
      const secondaryTickets = Array.from({ length: 30 }, (_, index) => ({ company_id: secondary.id, type: 'incident', subject: `Other company request ${index + 1}`, description: `Isolation fixture ${runId}`, requester_id: users[index % 20].id, impact: 3, urgency: 3, priority: 'p3', status: 'open' }));
      await tx`insert into tickets ${tx(primaryTickets, 'company_id', 'type', 'subject', 'description', 'requester_id', 'assignee_id', 'impact', 'urgency', 'priority', 'status')}`;
      await tx`insert into tickets ${tx(secondaryTickets, 'company_id', 'type', 'subject', 'description', 'requester_id', 'impact', 'urgency', 'priority', 'status')}`;
      const assets = users.map((user, index) => ({ company_id: primary.id, asset_tag: `PERF-${runId}-${String(index + 1).padStart(3, '0')}`, type: 'equipment', name: `Synthetic asset ${index + 1}`, status: 'assigned', custodian_id: user.id, metadata: { seed: runId }, created_at: new Date(), updated_at: new Date() }));
      const insertedAssets = await tx`insert into assets ${tx(assets, 'company_id', 'asset_tag', 'type', 'name', 'status', 'custodian_id', 'metadata', 'created_at', 'updated_at')} returning id, custodian_id`;
      const assetHistory = insertedAssets.map((asset) => ({ company_id: primary.id, asset_id: asset.id, actor_user_id: users[0].id, action: 'seeded', to_custodian_id: asset.custodian_id, details: { runId } }));
      await tx`insert into asset_history ${tx(assetHistory, 'company_id', 'asset_id', 'actor_user_id', 'action', 'to_custodian_id', 'details')}`;
      const forms = ['laptop', 'software', 'starter', 'leaver'].map((item_type) => ({ company_id: primary.id, item_type, version: 1, title: `Synthetic ${item_type}`, schema: { fields: [] }, active: true }));
      const insertedForms = await tx`insert into catalog_forms ${tx(forms, 'company_id', 'item_type', 'version', 'title', 'schema', 'active')} returning id, item_type`;
      const requests = users.map((user, index) => { const form = insertedForms[index % insertedForms.length]; return { company_id: primary.id, form_id: form.id, requester_id: user.id, item_type: form.item_type, form_version: 1, form_data: { seed: runId, requester: user.email } }; });
      await tx`insert into catalog_requests ${tx(requests, 'company_id', 'form_id', 'requester_id', 'item_type', 'form_version', 'form_data')}`;
      return { primaryCompanyId: primary.id, secondCompanyId: secondary.id, adminId: users[0].id, primaryCount: primaryTickets.length, secondCount: secondaryTickets.length, assets: insertedAssets.length, catalogRequests: requests.length, historyRows: assetHistory.length };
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
    const concurrentStarted = performance.now();
    const concurrentPages = await Promise.all(Array.from({ length: 20 }, () => queryTickets(inserted.primaryCompanyId, inserted.adminId, 'admin', { page: 1, pageSize: 25 })));
    const concurrentWallMilliseconds = Number((performance.now() - concurrentStarted).toFixed(2));
    for (const page of concurrentPages) { assert.equal(page.total, inserted.primaryCount); assert.equal(page.tickets.length, 25); }
    assert.equal(secondCompanyPage.total, inserted.secondCount);
    assert.equal(secondCompanyPage.tickets.length, 25);
    process.stdout.write(JSON.stringify({ runId, ...inserted, people: 300, primaryPages: pageTimings, secondCompany: { total: secondCompanyPage.total, pageSize: 25, milliseconds: secondCompanyMilliseconds }, concurrent: { requests: concurrentPages.length, wallMilliseconds: concurrentWallMilliseconds }, cleanup: `RELAY_ALLOW_PERF_SEED=1 node scripts/seed-performance.mjs --cleanup=${runId}` }) + '\n');
  }
} finally {
  if (appClientUsed) await getSql().end({ timeout: 5 });
  await sql.end({ timeout: 5 });
}
