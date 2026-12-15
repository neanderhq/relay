import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export async function withDatabaseBefore(tag, check) {
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  const source = new URL(database);
  source.pathname = '/postgres';
  const dbName = 'relay_migration_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: source.href });
  const previous = await mkdtemp(join(tmpdir(), 'relay-before-migration-'));
  let pool;
  try {
    await admin.query('CREATE DATABASE "' + dbName + '"');
    database.pathname = '/' + dbName;
    pool = new pg.Pool({ connectionString: database.href });
    const oldDir = resolve('drizzle');
    const journal = JSON.parse(await readFile(join(oldDir, 'meta/_journal.json'), 'utf8'));
    const cutoff = journal.entries.findIndex(entry => entry.tag === tag);
    assert.ok(cutoff > 0, `Missing migration ${tag}`);
    journal.entries = journal.entries.slice(0, cutoff);
    for (const entry of journal.entries) {
      const name = entry.tag + '.sql';
      await symlink(join(oldDir, name), join(previous, name));
    }
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: previous });
    await check(pool, database.href);
  } finally {
    await pool?.end();
    await admin.query('DROP DATABASE IF EXISTS "' + dbName + '" WITH (FORCE)');
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
}
