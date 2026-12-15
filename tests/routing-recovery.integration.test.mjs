import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { getSql } from '../db/client.ts';
import { backupCompany, restoreCompany } from '../lib/recovery/service.ts';
import { createTicket } from '../lib/tickets/service.ts';
import { requireDatabaseUrl } from './integration-support.mjs';

test('routing upgrade cleans legacy targets and recovery preserves a former requester', async () => {
  const database = new URL(requireDatabaseUrl());
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  const adminUrl = new URL(database);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Pool({ connectionString: adminUrl.href });
  const databaseName = `relay_routing_${randomUUID().replaceAll('-', '')}`;
  const previous = await mkdtemp(join(tmpdir(), 'relay-routing-before-'));
  let pool;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    database.pathname = `/${databaseName}`;
    process.env.DATABASE_URL = database.href;
    process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-routing-recovery-test-signing-key';
    pool = getSql();
    const db = drizzle(pool);
    const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url));
    const journal = JSON.parse(await readFile(join(migrations, 'meta/_journal.json'), 'utf8'));
    const cutoff = journal.entries.findIndex((entry) => entry.tag === '0021_routing_target_scope');
    assert.ok(cutoff > 0);
    journal.entries = journal.entries.slice(0, cutoff);
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) await symlink(join(migrations, `${tag}.sql`), join(previous, `${tag}.sql`));
    await migrate(db, { migrationsFolder: previous });

    const { rows: [source, other] } = await pool.query("INSERT INTO companies (name, slug) VALUES ('Source','source'), ('Other','other') RETURNING id");
    const { rows: [manager, requester, outsider] } = await pool.query(`INSERT INTO users (name, email, password_hash)
      VALUES ('Source admin','manager@example.test','unused'), ('Former requester','requester@example.test','unused'),
      ('Outside staff','outsider@example.test','unused') RETURNING id, name, email`);
    await pool.query("INSERT INTO memberships (user_id, company_id, role) VALUES ($1,$4,'admin'), ($2,$4,'requester'), ($3,$5,'technician')",
      [manager.id, requester.id, outsider.id, source.id, other.id]);
    const { rows: [queue, otherQueue] } = await pool.query("INSERT INTO groups (company_id, name) VALUES ($1,'Local queue'), ($2,'Other queue') RETURNING id", [source.id, other.id]);
    const ticket = await createTicket(source.id, requester.id, 'requester', {
      type: 'incident', subject: 'Keep requester history', description: 'Recovery fixture', impact: 3, urgency: 3,
    });
    await pool.query('DELETE FROM memberships WHERE user_id=$1 AND company_id=$2', [requester.id, source.id]);
    await pool.query(`INSERT INTO routing_rules (company_id, name, target_assignee_id, target_group_id)
      VALUES ($1,'Legacy targets',$2,$3), ($1,'Keep local queue',$2,$4), ($1,'Valid targets',$5,$4)`,
      [source.id, outsider.id, otherQueue.id, queue.id, manager.id]);

    const backup = await backupCompany(source.id, manager.id, 'admin');
    const profile = backup.manifest.tables.users.find((user) => user.id === requester.id);
    assert.equal(profile?.email, requester.email);
    assert.equal(Object.hasOwn(profile, 'password_hash'), false);
    for (const value of [outsider.id, outsider.name, outsider.email, otherQueue.id]) {
      assert.equal(JSON.stringify(backup.manifest).includes(value), false);
    }

    await migrate(db, { migrationsFolder: migrations });
    const { rows: rules } = await pool.query('SELECT name, target_assignee_id, target_group_id, active FROM routing_rules WHERE company_id=$1 ORDER BY name', [source.id]);
    assert.deepEqual(rules, [
      { name: 'Keep local queue', target_assignee_id: null, target_group_id: queue.id, active: true },
      { name: 'Legacy targets', target_assignee_id: null, target_group_id: null, active: false },
      { name: 'Valid targets', target_assignee_id: manager.id, target_group_id: queue.id, active: true },
    ]);
    for (const [assignee, group, constraint] of [
      [outsider.id, null, 'routing_rules_company_assignee_fk'],
      [null, otherQueue.id, 'routing_rules_company_group_fk'],
    ]) {
      await assert.rejects(pool.query(`INSERT INTO routing_rules (company_id, name, target_assignee_id, target_group_id)
        VALUES ($1,'Rejected target',$2,$3)`, [source.id, assignee, group]), { code: '23503', constraint });
    }

    const restored = await restoreCompany(backup, source.id, manager.id, 'admin');
    const { rows: [restoredTicket] } = await pool.query('SELECT requester_id FROM tickets WHERE company_id=$1 AND subject=$2', [restored.company, ticket.subject]);
    assert.equal(restoredTicket?.requester_id, requester.id);
    assert.equal(restored.counts.routing_rules, 3);

    await pool.query('DELETE FROM memberships WHERE user_id=$1 AND company_id=$2', [manager.id, source.id]);
    await pool.query('DELETE FROM groups WHERE id=$1', [queue.id]);
    const { rows: [clearedRule] } = await pool.query("SELECT company_id, target_assignee_id, target_group_id FROM routing_rules WHERE company_id=$1 AND name='Valid targets'", [source.id]);
    assert.deepEqual(clearedRule, { company_id: source.id, target_assignee_id: null, target_group_id: null });
  } finally {
    await pool?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
});
