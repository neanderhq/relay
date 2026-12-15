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
import { addMessage, createTicket } from '../lib/tickets/service.ts';

test('routing migration and backups retain only company targets and preserve audited message authors', async () => {
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  assert.equal(database.search, '');
  const adminUrl = new URL('/postgres', database);
  const admin = new pg.Pool({ connectionString: adminUrl.href });
  const databaseName = 'relay_routing_' + randomUUID().replaceAll('-', '');
  const previous = await mkdtemp(join(tmpdir(), 'relay-routing-before-'));
  let pool;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    database.pathname = '/' + databaseName;
    process.env.DATABASE_URL = database.href;
    process.env.RELAY_BACKUP_SIGNING_KEY = randomUUID();
    process.env.RELAY_QUEUE_SECRET = randomUUID();
    const migrations = resolve('drizzle');
    const journal = JSON.parse(await readFile(join(migrations, 'meta/_journal.json'), 'utf8'));
    const cutoff = journal.entries.findIndex(({ tag }) => tag === '0024_routing_target_scope');
    assert.ok(cutoff > 0);
    journal.entries = journal.entries.slice(0, cutoff);
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) await symlink(join(migrations, `${tag}.sql`), join(previous, `${tag}.sql`));
    pool = getSql();
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: previous });

    const { rows: [source, other] } = await pool.query("INSERT INTO companies (name, slug) VALUES ('Source company','source'), ('Other company','other') RETURNING id");
    const { rows: [manager, replier, noteAuthor, outsider, inactiveMember, inactiveAccount, requester] } = await pool.query(`
      INSERT INTO users (name, email, password_hash, active) VALUES
        ('Manager','manager@example.test','unused',true), ('Former replier','replier@example.test','unused',true),
        ('Former note author','notes@example.test','unused',true), ('Unrelated staff','other@example.test','unused',true),
        ('Inactive membership','member@example.test','unused',true), ('Inactive account','account@example.test','unused',false),
        ('Requester','requester@example.test','unused',true) RETURNING id, name, email`);
    await pool.query(`INSERT INTO memberships (user_id, company_id, role, active) VALUES
      ($1,$8,'admin',true), ($2,$8,'technician',true), ($3,$8,'technician',true), ($4,$9,'technician',true),
      ($5,$8,'technician',false), ($6,$8,'technician',true), ($7,$8,'requester',true)`,
      [manager.id, replier.id, noteAuthor.id, outsider.id, inactiveMember.id, inactiveAccount.id, requester.id, source.id, other.id]);
    const { rows: [queue, outsideQueue] } = await pool.query("INSERT INTO groups (company_id, name) VALUES ($1,'Local queue'), ($2,'Other queue') RETURNING id", [source.id, other.id]);
    const ticket = await createTicket(source.id, manager.id, 'admin', {
      type: 'incident', subject: 'Preserve message history', description: 'Fictional recovery fixture', impact: 3, urgency: 3,
    });
    await addMessage(source.id, replier.id, 'technician', ticket.id, 'Public reply', 'public');
    await addMessage(source.id, noteAuthor.id, 'technician', ticket.id, 'Private note', 'private');
    await pool.query('DELETE FROM memberships WHERE company_id=$1 AND user_id IN ($2,$3)', [source.id, replier.id, noteAuthor.id]);

    await pool.query(`INSERT INTO routing_rules (company_id, name, target_assignee_id, target_group_id) VALUES
      ($1,'Foreign targets',$2,$3), ($1,'Inactive membership',$4,$7), ($1,'Inactive account',$5,NULL),
      ($1,'Non-staff member',$6,NULL), ($1,'Valid targets',$8,$7)`,
      [source.id, outsider.id, outsideQueue.id, inactiveMember.id, inactiveAccount.id, requester.id, queue.id, manager.id]);
    const legacy = await backupCompany(source.id, manager.id, 'admin');
    for (const value of [outsider.id, outsider.name, outsider.email, outsideQueue.id]) {
      assert.equal(JSON.stringify(legacy.manifest).includes(value), false);
    }
    const legacyRule = legacy.manifest.tables.routing_rules.find(({ name }) => name === 'Foreign targets');
    assert.deepEqual([legacyRule.target_assignee_id, legacyRule.target_group_id, legacyRule.active], [null, null, false]);

    await migrate(db, { migrationsFolder: migrations });
    const { rows: rules } = await pool.query('SELECT name, target_assignee_id, target_group_id, active FROM routing_rules WHERE company_id=$1', [source.id]);
    assert.deepEqual(Object.fromEntries(rules.map(rule => [rule.name, [rule.target_assignee_id, rule.target_group_id, rule.active]])), {
      'Foreign targets': [null, null, false],
      'Inactive membership': [null, queue.id, true],
      'Inactive account': [null, null, false],
      'Non-staff member': [null, null, false],
      'Valid targets': [manager.id, queue.id, true],
    });
    for (const [assignee, group, constraint] of [
      [outsider.id, null, 'routing_rules_company_assignee_fk'],
      [null, outsideQueue.id, 'routing_rules_company_group_fk'],
    ]) {
      await assert.rejects(pool.query("INSERT INTO routing_rules (company_id, name, target_assignee_id, target_group_id) VALUES ($1,'Rejected fixture',$2,$3)",
        [source.id, assignee, group]), { code: '23503', constraint });
    }

    const backup = await backupCompany(source.id, manager.id, 'admin');
    for (const author of [replier, noteAuthor]) {
      const profile = backup.manifest.tables.users.find(({ id }) => id === author.id);
      assert.equal(profile?.email, author.email);
      assert.equal(Object.hasOwn(profile, 'password_hash'), false);
      assert.equal(Object.hasOwn(profile, 'managed_identity'), false);
    }
    const restored = await restoreCompany(backup, source.id, manager.id, 'admin');
    const { rows: messages } = await pool.query(`SELECT message.author_user_id, message.visibility FROM ticket_messages message
      JOIN tickets ticket ON ticket.id=message.ticket_id WHERE ticket.company_id=$1 ORDER BY message.body`, [restored.company]);
    assert.deepEqual(messages, [
      { author_user_id: noteAuthor.id, visibility: 'private' },
      { author_user_id: replier.id, visibility: 'public' },
    ]);
    assert.equal(restored.counts.routing_rules, rules.length);
    await pool.query('DELETE FROM memberships WHERE user_id=$1 AND company_id=$2', [manager.id, source.id]);
    await pool.query('DELETE FROM groups WHERE id=$1', [queue.id]);
    const { rows: [clearedRule] } = await pool.query("SELECT company_id, target_assignee_id, target_group_id FROM routing_rules WHERE company_id=$1 AND name='Valid targets'", [source.id]);
    assert.deepEqual(clearedRule, { company_id: source.id, target_assignee_id: null, target_group_id: null });
  } finally {
    await pool?.end();
    try { await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`); }
    finally {
      await admin.end();
      await rm(previous, { recursive: true, force: true });
    }
  }
});
