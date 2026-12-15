import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { withDatabaseBefore } from './migration-fixture.mjs';

function runPublishedMigrator(databaseUrl) {
  const migration = spawnSync(process.execPath, ['.neander/migrate.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(migration.error, undefined, migration.error?.message);
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
}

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

    runPublishedMigrator(isolatedUrl.toString());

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

test('upgrading a populated database deactivates only memberships awaiting invitations', async () => {
  await withDatabaseBefore('0023_pending_import_memberships', async (pool, databaseUrl) => {
    const { rows: [target, other] } = await pool.query(`insert into companies(name,slug) values
      ('Import fixture','import-fixture'), ('Other fixture','other-fixture') returning id`);
    const { rows: [pending, enrolled] } = await pool.query(`insert into users(email,name,password_hash) values
      ('pending@example.invalid','Pending employee','unused-test-hash'),
      ('enrolled@example.invalid','Enrolled employee','unused-test-hash') returning id`);
    await pool.query(`insert into memberships(company_id,user_id,role,active) values
      ($1,$2,'admin',true), ($1,$3,'admin',true), ($4,$2,'requester',true)`,
    [target.id, pending.id, enrolled.id, other.id]);
    await pool.query(`insert into people_audit(company_id,actor_user_id,target_user_id,action,details)
      values ($1,$2,$3,'person.awaiting_invitation','{}')`, [target.id, enrolled.id, pending.id]);

    runPublishedMigrator(databaseUrl);

    const { rows } = await pool.query('select company_id,user_id,active from memberships');
    assert.deepEqual(Object.fromEntries(rows.map((row) => [`${row.company_id}/${row.user_id}`, row.active])), {
      [`${target.id}/${pending.id}`]: false,
      [`${target.id}/${enrolled.id}`]: true,
      [`${other.id}/${pending.id}`]: true,
    });
  });
});
