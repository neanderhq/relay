import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { getSql } from '../db/client.ts';
import { backupCompany, restoreCompany } from '../lib/recovery/service.ts';
import { fixture, requireDatabaseUrl } from './integration-support.mjs';

test('legacy routing targets are scoped in backups and repaired by migration', async (t) => {
  const originalUrl = requireDatabaseUrl();
  const database = new URL(originalUrl);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  const adminUrl = new URL('/postgres', database);
  const dbName = 'relay_routing_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: adminUrl.href });
  const previous = await mkdtemp(join(tmpdir(), 'relay-routing-before-'));
  let pool;
  try {
    const migrationsFolder = resolve('drizzle');
    const journal = JSON.parse(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8'));
    const migration = journal.entries.find(({ tag }) => tag === '0021_routing_target_scope');
    assert.ok(migration);
    journal.entries = journal.entries.filter(({ idx }) => idx < migration.idx);
    for (const { tag } of journal.entries) {
      await symlink(join(migrationsFolder, `${tag}.sql`), join(previous, `${tag}.sql`));
    }
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));

    await admin.query(`CREATE DATABASE "${dbName}"`);
    database.pathname = '/' + dbName;
    process.env.DATABASE_URL = database.href;
    process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-routing-backup-signing-key-for-tests';
    pool = getSql();
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: previous });

    await t.test('isolated routing and backup fixtures', async (fixtureTest) => {
      const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(fixtureTest);
      const localStaff = await addUser('technician');
      const foreignStaff = await addUser('technician', otherCompanyId, 'Other company staff');
      const [localGroup] = await sql`insert into groups (company_id, name) values (${companyId}, 'Local service desk') returning id`;
      const [foreignGroup] = await sql`insert into groups (company_id, name) values (${otherCompanyId}, 'Other service desk') returning id`;
      await sql`insert into routing_rules (company_id, name, target_assignee_id, target_group_id) values
        (${companyId}, 'Legacy out-of-scope rule', ${foreignStaff.id}, ${foreignGroup.id}),
        (${companyId}, 'Legacy ineligible rule', ${requesterId}, ${localGroup.id}),
        (${companyId}, 'Valid rule', ${localStaff.id}, ${localGroup.id})`;

      const backup = await backupCompany(companyId, userId, 'admin');
      const { manifest } = backup;
      assert.ok(manifest.tables.users.some(({ id }) => id === localStaff.id));
      assert.ok(!manifest.tables.users.some(({ id, email, name }) => id === foreignStaff.id || email === foreignStaff.email || name === 'Other company staff'));
      const legacy = manifest.tables.routing_rules.find(({ name }) => name === 'Legacy out-of-scope rule');
      assert.equal(legacy.target_assignee_id, null);
      assert.equal(legacy.target_group_id, null);
      assert.equal(legacy.active, false);

      await migrate(db, { migrationsFolder });
      const rules = await sql`select name, active, target_assignee_id, target_group_id from routing_rules where company_id = ${companyId} order by name`;
      assert.deepEqual([...rules], [
        { name: 'Legacy ineligible rule', active: false, target_assignee_id: null, target_group_id: localGroup.id },
        { name: 'Legacy out-of-scope rule', active: false, target_assignee_id: null, target_group_id: null },
        { name: 'Valid rule', active: true, target_assignee_id: localStaff.id, target_group_id: localGroup.id },
      ]);
      await assert.rejects(sql`update routing_rules set target_assignee_id = ${foreignStaff.id} where company_id = ${companyId} and name = 'Valid rule'`, { code: '23503', constraint_name: 'routing_rules_company_assignee_fk' });
      await assert.rejects(sql`update routing_rules set target_group_id = ${foreignGroup.id} where company_id = ${companyId} and name = 'Valid rule'`, { code: '23503', constraint_name: 'routing_rules_company_group_fk' });

      const restored = await restoreCompany(backup, companyId, userId, 'admin');
      try {
        const [restoredRule] = await sql`select rule.target_assignee_id, target.company_id as group_company_id
          from routing_rules rule join groups target on target.id = rule.target_group_id
          where rule.company_id = ${restored.company} and rule.name = 'Valid rule'`;
        assert.equal(restoredRule.target_assignee_id, localStaff.id);
        assert.equal(restoredRule.group_company_id, restored.company);
      } finally {
        await sql`delete from companies where id = ${restored.company}`;
      }

      await sql`delete from memberships where company_id = ${companyId} and user_id = ${localStaff.id}`;
      await sql`delete from groups where company_id = ${companyId} and id = ${localGroup.id}`;
      const [detached] = await sql`select target_assignee_id, target_group_id from routing_rules where company_id = ${companyId} and name = 'Valid rule'`;
      assert.deepEqual(detached, { target_assignee_id: null, target_group_id: null });
    });
  } finally {
    process.env.DATABASE_URL = originalUrl;
    await pool?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
});
