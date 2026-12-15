import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { getDb, getSql } from '../db/client.ts';
import { queueMail, seal } from '../lib/jobs/queue.ts';
import { listJobs, prepareMail, retryJob, runJobs } from '../lib/jobs/worker.ts';
import { setManagedMailEnv } from './managed-mail-fixture.mjs';

test('migrating a populated legacy queue preserves sent evidence and quarantines restored jobs', async (t) => {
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
    setManagedMailEnv(t, {
      DATABASE_URL: database.href,
      RELAY_QUEUE_SECRET: 'isolated-migration-fixture-queue-secret',
    });
    pool = getSql();
    const oldDir = process.cwd() + '/drizzle';
    const journal = JSON.parse(await readFile(join(oldDir, 'meta/_journal.json'), 'utf8'));
    const managedMailIndex = journal.entries.findIndex(({ tag }) => tag === '0020_managed_mail');
    assert.ok(managedMailIndex > 0);
    const addMigration = ({ tag }) => symlink(resolve(oldDir, `${tag}.sql`), join(previous, `${tag}.sql`));
    const journalPath = join(previous, 'meta/_journal.json');
    await mkdir(join(previous, 'meta'));
    const oldEntries = journal.entries.slice(0, managedMailIndex);
    await Promise.all(oldEntries.map(addMigration));
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: oldEntries }));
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
    const managedMail = journal.entries[managedMailIndex];
    await addMigration(managedMail);
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: [...oldEntries, managedMail] }));
    await migrate(drizzle(pool), { migrationsFolder: previous });

    const { rows } = await pool.query('select event_key,status,managed_request,provider_id,outbound_message_id,payload from delivery_jobs order by event_key');
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.event_key, row.status])), {
      accepted: 'sent', attempted: 'uncertain', fresh: 'pending', interrupted: 'uncertain',
      'manual-reset': 'uncertain', 'prior-uncertain': 'uncertain',
    });
    assert.ok(rows.every(row => row.managed_request === null && row.payload === 'v1.unchanged-fixture'));
    assert.equal(rows[0].provider_id, 'old-provider-receipt');
    assert.equal(rows[0].outbound_message_id, '<legacy@example.invalid>');
    assert.equal((await pool.query('select detail from delivery_attempts')).rows[0].detail, 'Earlier provider attempt');

    // A previously restored row still carries the restore marker. An ordinary
    // uncertain job can carry the same queue fields and must keep them.
    const claim = randomUUID();
    await pool.query(`insert into delivery_jobs
      (company_id, kind, event_key, status, last_error, payload, managed_request, managed_claim, managed_receipt_seen, attempts)
      values ($1, 'ticket_reply', 'restored-retry', 'uncertain', 'Restored queue item requires review before delivery',
        'v1.fixture', 'v1.request', $2, true, 2),
        ($1, 'ticket_reply', 'active-uncertain', 'uncertain', 'Saved managed receipt could not be read',
        'v1.fixture', 'v1.request', $2, true, 2)`, [company.id, claim]);

    const { rows: [restoredCompany] } = await pool.query(
      "insert into companies(name, slug) values ('Restored fixture', 'restored-fixture') returning id");
    const { rows: [actor] } = await pool.query(
      "insert into users(name, email, password_hash) values ('Fixture admin', 'admin@example.invalid', 'unused') returning id");
    const restoredAt = '2020-02-01T00:00:00Z';
    await pool.query(`insert into people_audit (company_id, actor_user_id, action, details, created_at)
      values ($1, $2, 'recovery.restored', $3, $4)`,
      [restoredCompany.id, actor.id, { sourceCompanyId: company.id }, restoredAt]);

    const payload = { email: 'fixture@example.invalid', subject: 'Fictional reply', text: 'Fixture content' };
    const formatted = prepareMail(payload);
    assert.ok('request' in formatted);
    const previousError = 'Managed queue acknowledgement unavailable; retrying the same key and request';
    const { rows: [imported] } = await pool.query(`insert into delivery_jobs
      (company_id, kind, event_key, status, last_error, payload, managed_request, attempts, created_at)
      values ($1, 'ticket_reply', 'imported-retry', 'retry', $2, $3, $4, 1, '2020-01-31T00:00:00Z')
      returning id`, [restoredCompany.id, previousError, seal(payload), seal(formatted.request)]);
    await pool.query("insert into delivery_attempts (job_id, status, detail) values ($1, 'retry', $2)",
      [imported.id, previousError]);
    const [newJob] = await queueMail(getDb(), restoredCompany.id, 'ticket_reply', 'post-restore', payload);

    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
    const { rows: [active, restored] } = await pool.query(`select status, payload, managed_request,
      managed_claim, managed_receipt_seen, attempts, next_at > now() as unscheduled
      from delivery_jobs where event_key in ('active-uncertain', 'restored-retry') order by event_key`);
    assert.deepEqual(restored, {
      status: 'restored', payload: '', managed_request: null, managed_claim: null,
      managed_receipt_seen: false, attempts: 2, unscheduled: true,
    });
    assert.deepEqual(active, {
      status: 'uncertain', payload: 'v1.fixture', managed_request: 'v1.request',
      managed_claim: claim, managed_receipt_seen: true, attempts: 2, unscheduled: false,
    });

    const { rows: [importedState] } = await pool.query(`select status, payload, managed_request,
      managed_claim, managed_receipt_seen, attempts, next_at > now() as unscheduled
      from delivery_jobs where id = $1`, [imported.id]);
    assert.deepEqual(importedState, {
      status: 'restored', payload: '', managed_request: null, managed_claim: null,
      managed_receipt_seen: false, attempts: 1, unscheduled: true,
    });
    await assert.rejects(retryJob(restoredCompany.id, imported.id), /Only failed or not-configured jobs may be retried/);
    const submissions = [];
    const transport = async (_url, init) => {
      submissions.push([init.method, new Headers(init.headers).get('idempotency-key')]);
      return Response.json({ status: 'accepted', provider_message_id: 'fixture-receipt' });
    };
    assert.deepEqual(await runJobs(transport, restoredCompany.id), { processed: 1, accepted: 1 });
    assert.deepEqual(submissions, [['POST', newJob.id]]);
    const history = (await listJobs(restoredCompany.id)).find(job => job.id === imported.id);
    assert.equal(history.status, 'restored');
    assert.equal(history.attempts, 1);
    assert.deepEqual(history.deliveryAttempts.map(({ status, detail }) => ({ status, detail })), [
      { status: 'retry', detail: previousError },
    ]);
  } finally {
    await pool?.end();
    await admin.query('DROP DATABASE IF EXISTS "' + dbName + '" WITH (FORCE)');
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
});
