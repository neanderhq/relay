import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { withDatabaseBefore } from './migration-fixture.mjs';

test('node-postgres migrator builds the complete schema in an empty database', async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl?.trim(), 'DATABASE_URL is required for the empty-database migration test');

  const pg = (await import('pg')).default;
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  const databaseName = `relay_migration_${randomUUID().replaceAll('-', '')}`;
  await admin.connect();
  let pool;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: isolatedUrl.toString() });

    const before = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
    assert.deepEqual(before.rows, [], 'test database must begin without tables');

    const migration = spawnSync(process.execPath, ['.neander/migrate.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(migration.error, undefined, migration.error?.message);
    assert.equal(migration.status, 0, migration.stderr || migration.stdout);

    const schema = await import('../db/schema.ts');
    const { getTableName } = await import('drizzle-orm');
    const expectedTables = Object.values(schema)
      .filter((value) => value?.[Symbol.for('drizzle:Name')])
      .map(getTableName)
      .sort();
    const actual = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '__drizzle_migrations' ORDER BY tablename");
    assert.deepEqual(actual.rows.map((row) => row.tablename), expectedTables);

    const expectedEnums = Object.values(schema).filter((value) => value?.enumName && Array.isArray(value.enumValues)).map((value) => value.enumName).sort();
    const enums = await pool.query("SELECT typname FROM pg_type WHERE typtype = 'e' AND typnamespace = 'public'::regnamespace ORDER BY typname");
    assert.deepEqual(enums.rows.map((row) => row.typname), expectedEnums);

    const sqlMigrations = (await readdir(new URL('../drizzle/', import.meta.url))).filter((name) => name.endsWith('.sql'));
    const applied = await pool.query('SELECT count(*)::int AS count FROM drizzle."__drizzle_migrations"');
    assert.equal(applied.rows[0].count, sqlMigrations.length);
  } finally {
    try {
      await pool?.end();
    } finally {
      try {
        await admin.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
          [databaseName],
        );
        await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      } finally {
        await admin.end();
      }
    }
  }
});

test('migration sets legacy imports pending and preserves enrolled memberships and existing assignments', async () => {
  await withDatabaseBefore('0023_pending_import_memberships', async (pool) => {
    const [{ id: company }, { id: otherCompany }] = (await pool.query(
      "insert into companies(name,slug) values ('Migration company','migration-company'), ('Other company','other-company') returning id",
    )).rows;
    const [{ id: employee }, { id: enrolled }] = (await pool.query(
      "insert into users(email,name,password_hash) values ('pending@example.test','Pending','fixture'), ('enrolled@example.test','Enrolled','fixture') returning id",
    )).rows;
    await pool.query(`insert into memberships(company_id,user_id,role)
      values ($1,$2,'technician'), ($1,$3,'admin'), ($4,$2,'requester')`, [company, employee, enrolled, otherCompany]);
    await pool.query(`insert into people_audit(company_id,actor_user_id,target_user_id,action,details)
      values ($1,$3,$2,'person.awaiting_invitation','{}'), ($1,$3,$3,'person.invitation_activated','{}')`, [company, employee, enrolled]);
    await pool.query(`insert into tickets(company_id,requester_id,assignee_id,type,subject,description,impact,urgency,priority)
      values ($1,$2,$3,'incident','Fixture assignment','Open work',2,2,'p3')`, [company, enrolled, employee]);

    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
    const memberships = (await pool.query('select company_id, user_id, role, active, awaiting_invitation from memberships')).rows;
    assert.deepEqual(memberships.find((row) => row.company_id === company && row.user_id === employee), {
      company_id: company, user_id: employee, role: 'technician', active: false, awaiting_invitation: true,
    });
    assert.equal(memberships.filter((row) => row.active && !row.awaiting_invitation).length, 2);
    assert.deepEqual((await pool.query('select assignee_id, status from tickets where company_id=$1', [company])).rows,
      [{ assignee_id: employee, status: 'open' }]);
  });
});
