import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireDatabaseUrl } from './integration-support.mjs';

test('catalog requests enforce ordered approvals, idempotency, and tenant boundaries', async () => {
  const databaseUrl = requireDatabaseUrl();
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { prepare: false });
  try {
    const suffix = Date.now().toString();
    const [companyA] = await sql`insert into companies (name, slug) values (${`Catalog A ${suffix}`}, ${`catalog-a-${suffix}`}) returning id`;
    const [companyB] = await sql`insert into companies (name, slug) values (${`Catalog B ${suffix}`}, ${`catalog-b-${suffix}`}) returning id`;
    const { hashPassword } = await import('../lib/auth/crypto.ts');
    const password = await hashPassword('correct horse battery staple');
    const [requester] = await sql`insert into users (email, name, password_hash) values (${`catalog-requester-${suffix}@example.test`}, 'Requester', ${password}) returning id`;
    const [manager] = await sql`insert into users (email, name, password_hash) values (${`catalog-manager-${suffix}@example.test`}, 'Manager', ${password}) returning id`;
    const [owner] = await sql`insert into users (email, name, password_hash) values (${`catalog-owner-${suffix}@example.test`}, 'Owner', ${password}) returning id`;
    await sql`insert into memberships (user_id, company_id, role) values (${requester.id}, ${companyA.id}, 'requester'), (${manager.id}, ${companyA.id}, 'it_manager'), (${owner.id}, ${companyA.id}, 'technician')`;
    const catalog = await import('../lib/catalog/service.ts');
    await catalog.ensureDefaultCatalogForms(companyA.id);
    const request = await catalog.createCatalogRequest(companyA.id, requester.id, 'requester', 'laptop', { model: 'Standard', startDate: '2026-12-01', reason: 'New starter' });
    assert.equal((await catalog.listCatalogRequests(companyB.id, requester.id, 'requester')).length, 0);
    await assert.rejects(() => catalog.addCatalogTask(companyA.id, owner.id, 'technician', request.id, 'Prepare laptop'), /approved/);
    await assert.rejects(() => catalog.decideCatalogApproval(companyA.id, owner.id, 'technician', request.id, 'service_owner', 'approved', request.revision), /Manager approval/);
    const managerApproval = await catalog.decideCatalogApproval(companyA.id, manager.id, 'it_manager', request.id, 'manager', 'approved', request.revision, undefined, 'manager-1');
    assert.equal(managerApproval.decision, 'approved');
    const ownerApproval = await catalog.decideCatalogApproval(companyA.id, owner.id, 'technician', request.id, 'service_owner', 'approved', request.revision + 1, undefined, 'owner-1');
    assert.equal(ownerApproval.decision, 'approved');
    const duplicate = await catalog.decideCatalogApproval(companyA.id, owner.id, 'technician', request.id, 'service_owner', 'approved', request.revision + 1, undefined, 'owner-1');
    assert.equal(duplicate.id, ownerApproval.id);
    const task = await catalog.addCatalogTask(companyA.id, owner.id, 'technician', request.id, 'Prepare laptop', owner.id, 'task-1');
    assert.equal(task.status, 'open');
    await sql`delete from companies where id in (${companyA.id}, ${companyB.id})`;
  } finally { await sql.end(); }
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end({ timeout: 5 }); } });
