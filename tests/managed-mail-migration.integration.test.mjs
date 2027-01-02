import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { getSql } from '../db/client.ts';
import { seal } from '../lib/jobs/queue.ts';
import { retryJob, runJobs } from '../lib/jobs/worker.ts';
import { ingestInbound } from '../lib/mail/service.ts';
import { assertSigned, setManagedMailEnv } from './managed-mail-fixture.mjs';

async function withDatabaseBefore(tag, check) {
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
    await admin.query('DROP DATABASE IF EXISTS "' + dbName + '"');
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
}

test('upgrading approval mail preserves the current notice after a saved nonmaterial edit', async (t) => {
  setManagedMailEnv(t, { RELAY_QUEUE_SECRET: 'fictional-approval-mail-migration-key' });
  await withDatabaseBefore('0029_change_approval_version', async (pool, databaseUrl) => {
    const { rows: [company] } = await pool.query("INSERT INTO companies(name,slug) VALUES ('Approval fixture','approval-fixture') RETURNING id");
    const { rows: [requester, approver] } = await pool.query(`INSERT INTO users(email,name,password_hash) VALUES
      ('requester@example.invalid','Requester','fixture'), ('approver@example.invalid','Approver','fixture') RETURNING id,email`);
    await pool.query("INSERT INTO memberships(company_id,user_id,role) VALUES ($1,$2,'it_manager'), ($1,$3,'it_manager')",
      [company.id, requester.id, approver.id]);
    const addChange = async (number, version) => (await pool.query(`INSERT INTO changes
      (company_id,number,title,description,requester_id,owner_id,type,risk,implementation_plan,test_plan,rollback_plan,status,version,outcome)
      VALUES ($1,$2,'Fixture change','Fictional change',$3,$3,'normal',1,'Install','Verify','Revert','pending_approval',$4,'Recorded during planning')
      RETURNING id`, [company.id, number, requester.id, version])).rows[0].id;
    const addAudit = (change, action, details, time) => pool.query(`INSERT INTO change_audit
      (company_id,change_id,actor_user_id,action,details,created_at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [company.id, change, requester.id, action, details, time]);
    const addNotice = async (change, version, time) => (await pool.query(`INSERT INTO delivery_jobs
      (company_id,kind,event_key,payload,created_at) VALUES ($1,'change_approval',$2,$3,$4) RETURNING id`,
    [company.id, `change-approval:${change}:${version}:${approver.id}`,
      seal({ email: approver.email, subject: 'Approval required', text: 'Fictional change' }), time])).rows[0].id;

    const submittedAt = '2026-01-01T00:00:02Z';
    const reapprovedAt = '2026-01-01T00:00:01Z'; // Transaction began earlier while waiting for the change lock.
    const editedAt = '2026-01-01T00:00:03Z';
    const addLegacyHistory = async (number, reapproval) => {
      const change = await addChange(number, reapproval ? 4 : 3);
      await addAudit(change, 'change.updated', { status: 'pending_approval' }, submittedAt);
      const first = await addNotice(change, 2, submittedAt);
      let replacement;
      if (reapproval) {
        await addAudit(change, 'change.material_edit', { risk: 2 }, reapprovedAt);
        if (reapproval === 'queued') replacement = await addNotice(change, 3, reapprovedAt);
      }
      await addAudit(change, 'change.updated', { outcome: 'Recorded during planning' }, editedAt);
      return { first, replacement };
    };
    const original = await addLegacyHistory('FIXTURE-1');
    const superseded = await addLegacyHistory('FIXTURE-2', 'queued');
    const unmatched = await addLegacyHistory('FIXTURE-3', 'no-recipient');

    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import { getSql } from './db/client.ts';
      import { runJobs } from './lib/jobs/worker.ts';
      import { assertSigned } from './tests/managed-mail-fixture.mjs';
      const calls = [];
      try {
        await runJobs(async (_url, init) => {
          calls.push([init.method, assertSigned(init).get('idempotency-key'), JSON.parse(init.body).to]);
          return Response.json({ status: 'accepted', provider_message_id: 'fixture-approval-receipt' });
        }, process.env.FIXTURE_COMPANY_ID);
        console.log(JSON.stringify(calls));
      } finally { await getSql().end(); }
    `], { env: { ...process.env, DATABASE_URL: databaseUrl, FIXTURE_COMPANY_ID: company.id } });
    const calls = JSON.parse(stdout);
    assert.deepEqual(calls.sort(), [original.first, superseded.replacement]
      .map(id => ['POST', id, [approver.email]]).sort());
    const { rows } = await pool.query('SELECT id,status FROM delivery_jobs WHERE company_id=$1', [company.id]);
    assert.deepEqual(Object.fromEntries(rows.map(({ id, status }) => [id, status])), {
      [original.first]: 'accepted', [superseded.first]: 'held',
      [superseded.replacement]: 'accepted', [unmatched.first]: 'held',
    });
  });
});

test('migrating imported placeholders preserves enrolled access and retires pending credentials', async () => {
  await withDatabaseBefore('0025_import_invitation_state', async (pool) => {
    const { rows: companies } = await pool.query(`insert into companies(name,slug)
      values ('Imports','import-fixture'), ('Other company','other-fixture') returning id`);
    const [company, otherCompany] = companies.map(({ id }) => id);
    const { rows: people } = await pool.query(`insert into users(email,name,password_hash) values
      ('pending@example.invalid','Pending','fixture'), ('enrolled@example.invalid','Enrolled','fixture'),
      ('shared@example.invalid','Shared','fixture'), ('disabled@example.invalid','Disabled','fixture') returning id`);
    const [pending, enrolled, shared, disabled] = people.map(({ id }) => id);
    await pool.query(`insert into memberships(company_id,user_id,role,active) values
      ($1,$3,'admin',true), ($1,$4,'admin',true), ($1,$5,'requester',true), ($2,$5,'requester',true),
      ($1,$6,'requester',false), ($2,$6,'requester',true)`, [company, otherCompany, pending, enrolled, shared, disabled]);
    await pool.query(`insert into people_audit(company_id,actor_user_id,target_user_id,action,details) values
      ($1,$3,$2,'person.awaiting_invitation','{}'), ($1,$3,$3,'person.invitation_activated','{}'),
      ($1,$3,$4,'person.awaiting_invitation','{}'), ($1,$3,$5,'person.awaiting_invitation','{}')`, [company, pending, enrolled, shared, disabled]);
    for (const user of [pending, enrolled, shared]) {
      await pool.query(`insert into recovery_tokens(user_id,token_hash,expires_at)
        values ($1,$2,now()+interval '1 hour')`, [user, randomUUID()]);
      await pool.query(`insert into sessions(user_id,token_hash,expires_at)
        values ($1,$2,now()+interval '1 hour')`, [user, randomUUID()]);
    }

    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
    const { rows: memberships } = await pool.query(
      'select company_id,user_id,active,awaiting_invitation,invitation_enrollment_blocked from memberships');
    for (const member of memberships) {
      const awaiting = member.company_id === company && [pending, shared, disabled].includes(member.user_id);
      assert.equal(member.awaiting_invitation, awaiting);
      assert.equal(member.active, !awaiting);
      assert.equal(member.invitation_enrollment_blocked, member.company_id === company && member.user_id === disabled);
    }
    const { rows: recoveries } = await pool.query('select user_id,used_at from recovery_tokens');
    const { rows: sessions } = await pool.query('select user_id,revoked_at from sessions');
    assert.deepEqual(recoveries.filter(({ used_at }) => used_at).map(({ user_id }) => user_id), [pending]);
    assert.deepEqual(sessions.filter(({ revoked_at }) => revoked_at).map(({ user_id }) => user_id), [pending]);
  });
});

test('migrating a populated legacy queue preserves sent evidence and holds attempted sends', async () => {
  await withDatabaseBefore('0020_managed_mail', async (pool) => {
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
  });
});

test('migrating restored delivery history preserves provider references and fresh mail', async (t) => {
  setManagedMailEnv(t, { RELAY_QUEUE_SECRET: 'fictional-restored-mail-migration-key' });
  await withDatabaseBefore('0021_restored_delivery_history', async (pool, databaseUrl) => {
    const previousUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    try {
      const [company] = (await pool.query("insert into companies(name,slug) values('Restored fixture','restored-fixture') returning id")).rows;
      const sender = 'staff@example.invalid';
      const [user] = (await pool.query('insert into users(email,name,password_hash) values($1,$2,$3) returning id',
        [sender, 'Fictional staff', 'unused-fixture-hash'])).rows;
      await pool.query("insert into memberships(company_id,user_id,role) values($1,$2,'admin')", [company.id, user.id]);
      const [ticket] = (await pool.query(`insert into tickets
        (company_id, requester_id, type, subject, description, impact, urgency, priority)
        values ($1,$2,'incident','Existing ticket','Migration fixture',2,2,'p2') returning id`, [company.id, user.id])).rows;
      await pool.query(`insert into people_audit(company_id,actor_user_id,action,details,created_at)
        values($1,$2,'recovery.restored','{}',now() - interval '1 day')`, [company.id, user.id]);
      await pool.query(`insert into delivery_jobs(company_id,ticket_id,kind,event_key,payload,status,provider_id,
        managed_request,managed_claim,managed_receipt_seen,created_at,last_error)
        values ($1,$2,'ticket_reply','history-accepted','fixture-payload','accepted','fixture-provider-ref',$3,null,true,now() - interval '2 days',null),
               ($1,$2,'ticket_reply','history-retry','fixture-payload','retry',null,$3,$4,false,now() - interval '2 days','Fixture worker error')`,
        [company.id, ticket.id, 'fixture-frozen-request', randomUUID()]);
      const { queueStaffEmail } = await import('../lib/mail/service.ts');
      const fresh = await queueStaffEmail(company.id, user.id, 'admin', {
        userId: user.id, idempotencyKey: 'fresh-mail', subject: 'New delivery', body: 'Fictional message',
      });

      await migrate(drizzle(pool), { migrationsFolder: './drizzle' });

      const { rows: history } = await pool.query(`select id, status, provider_id, payload, managed_request, managed_claim, managed_receipt_seen
        from delivery_jobs where company_id=$1 and event_key like 'history-%' order by event_key`, [company.id]);
      assert.deepEqual(history.map(job => job.status), ['accepted', 'restored']);
      assert.equal(history[0].provider_id, 'fixture-provider-ref');
      for (const job of history) {
        assert.equal(job.payload, '');
        assert.equal(job.managed_request, null);
        assert.equal(job.managed_claim, null);
        assert.equal(job.managed_receipt_seen, false);
        await assert.rejects(retryJob(company.id, job.id), /Only failed or not-configured/);
      }
      const submitted = [];
      const counts = await runJobs(async (_url, init) => {
        submitted.push(assertSigned(init).get('idempotency-key'));
        return Response.json({ status: 'accepted', provider_message_id: 'fixture-fresh-receipt' });
      }, company.id);
      assert.deepEqual(submitted, [fresh.id]);
      assert.deepEqual(counts, { processed: 1, accepted: 1 });

      const reply = await ingestInbound(company.id, {
        messageId: '<fixture-reply@example.invalid>', sender, subject: 'Re: Existing ticket',
        body: 'A reply to the existing ticket.', inReplyTo: '<fixture-provider-ref@example.invalid>',
      });
      assert.equal(reply.ticketId, ticket.id);
      assert.ok(reply.ticketMessageId);
    } finally {
      await getSql().end();
      process.env.DATABASE_URL = previousUrl;
    }
  });
});
