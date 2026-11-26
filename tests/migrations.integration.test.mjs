import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';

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
