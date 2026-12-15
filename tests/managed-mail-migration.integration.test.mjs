import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

test('migrating a populated legacy queue preserves sent evidence and holds attempted sends', async () => {
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  const source = new URL(database);
  source.pathname = '/postgres';
  const dbName = 'relay_ses_migration_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: source.href });
  const previous = await mkdtemp(join(tmpdir(), 'relay-mail-before-'));
  let pool;
  try {
    await admin.query('CREATE DATABASE "' + dbName + '"');
    database.pathname = '/' + dbName;
    pool = new pg.Pool({ connectionString: database.href });
    const oldDir = process.cwd() + '/drizzle';
    for (const entry of await readdir(oldDir)) {
      if (entry !== '0020_managed_mail.sql' && entry !== 'meta') await symlink(resolve(oldDir, entry), join(previous, entry));
    }
    const journal = JSON.parse(await readFile(join(oldDir, 'meta/_journal.json'), 'utf8'));
    const newMigration = journal.entries.find(({ tag }) => tag === '0020_managed_mail');
    assert.equal(newMigration.tag, '0020_managed_mail');
    journal.entries = journal.entries.filter(({ idx }) => idx < newMigration.idx);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: previous });
    const [company] = (await pool.query("insert into companies(name,slug) values('Migration fixture','migration-fixture') returning id")).rows;
    for (const [key, status, attempts, provider] of [
      ['fresh', 'pending', 0, null], ['accepted', 'sent', 1, 'old-provider-receipt'],
      ['attempted', 'retry', 1, null], ['interrupted', 'processing', 0, null],
      ['prior-uncertain', 'uncertain', 1, null], ['manual-reset', 'pending', 0, null],
    ]) {
      await pool.query('insert into delivery_jobs(company_id,kind,event_key,payload,status,attempts,provider_id,outbound_message_id) values($1,$2,$3,$4,$5,$6,$7,$8)',
        [company.id, 'ticket_reply', key, 'v1.unchanged-fixture', status, attempts, provider, key === 'accepted' ? '<legacy@example.invalid>' : null]);
    }
    await pool.query("insert into delivery_attempts(job_id,status,detail) select id,'retry','Earlier provider attempt' from delivery_jobs where event_key='manual-reset'");
    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });

    const { rows } = await pool.query('select event_key,status,managed_request,provider_id,outbound_message_id,payload from delivery_jobs order by event_key');
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.event_key, row.status])), {
      accepted: 'sent', attempted: 'uncertain', fresh: 'pending', interrupted: 'uncertain',
      'manual-reset': 'uncertain', 'prior-uncertain': 'uncertain',
    });
    assert.ok(rows.every(row => row.managed_request === null && row.payload === 'v1.unchanged-fixture'));
    assert.equal(rows[0].provider_id, 'old-provider-receipt');
    assert.equal(rows[0].outbound_message_id, '<legacy@example.invalid>');
    assert.equal((await pool.query('select detail from delivery_attempts')).rows[0].detail, 'Earlier provider attempt');
  } finally {
    await pool?.end();
    await admin.query('DROP DATABASE IF EXISTS "' + dbName + '" WITH (FORCE)');
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
});
