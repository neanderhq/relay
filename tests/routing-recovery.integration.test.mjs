import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { getSql } from '../db/client.ts';
import { createAsset, importAssets } from '../lib/assets/service.ts';
import { createChange, updateChange } from '../lib/changes/service.ts';
import { createArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { applyImport, previewImport } from '../lib/people/workflows.ts';
import { createProblem, linkProblemTicket, updateProblem } from '../lib/problems/service.ts';
import { archiveTicket, backupCompany, restoreCompany, restoreTicket } from '../lib/recovery/service.ts';
import { exportTickets } from '../lib/reports/service.ts';
import { saveView } from '../lib/tickets/queries.ts';
import { addAttachment, addMessage, addTask, createTicket } from '../lib/tickets/service.ts';

test('routing migration and backups retain company targets and preserve history after membership removal', async () => {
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
    const cutoff = journal.entries.findIndex(({ tag }) => tag === '0026_routing_target_scope');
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
    const { rows: [uploader, problemCreator, problemEditor, problemLinker, backupAdmin, articleOwner, articleReviewer, exporter] } = await pool.query(`INSERT INTO users (name, email, password_hash)
      VALUES ('Former uploader','uploader@example.test','unused'), ('Former problem creator','creator@example.test','unused'),
        ('Former problem editor','editor@example.test','unused'), ('Former problem linker','linker@example.test','unused'),
        ('Former backup administrator','backup@example.test','unused'), ('Former article owner','owner@example.test','unused'),
        ('Former article reviewer','reviewer@example.test','unused'), ('Former report exporter','exporter@example.test','unused')
      RETURNING id, email`);
    await pool.query(`INSERT INTO memberships (user_id, company_id, role) VALUES
      ($2,$1,'technician'), ($3,$1,'technician'), ($4,$1,'technician'), ($5,$1,'technician'), ($6,$1,'admin'),
      ($7,$1,'technician'), ($8,$1,'technician'), ($9,$1,'it_manager')`,
      [source.id, uploader.id, problemCreator.id, problemEditor.id, problemLinker.id, backupAdmin.id,
        articleOwner.id, articleReviewer.id, exporter.id]);
    const content = Buffer.from('Fictional attachment content');
    const attachment = await addAttachment(source.id, uploader.id, 'technician', ticket.id, {
      filename: 'fixture.txt', contentType: 'text/plain', bytes: content, visibility: 'public',
    });
    const problem = await createProblem(source.id, problemCreator.id, 'technician', {
      number: 'PRB-1', title: 'Recurring service interruption', description: 'Fictional problem history',
    });
    await updateProblem(source.id, problemEditor.id, 'technician', problem.id, { version: problem.version, status: 'open' });
    await linkProblemTicket(source.id, problemLinker.id, 'technician', problem.id, ticket.id);
    const [article] = await createArticle(source.id, articleOwner.id, 'technician', {
      title: 'Knowledge recovery fixture', body: 'Fictional article content', visibility: 'it_only',
    });
    await submitArticleReview(source.id, articleOwner.id, 'technician', article.id, articleReviewer.id, article.version);
    await exportTickets(source.id, exporter.id, 'it_manager');
    // Recreate the persisted forms of assignments from before provenance markers.
    const { rows: [priorReviewer, reopenedReviewer, priorProblemOwner, priorChangeOwner, undocumentedOwner] } = await pool.query(`
      INSERT INTO users (name, email, password_hash) VALUES
        ('Pre-patch reviewer','prior-reviewer@example.test','unused'),
        ('Reopened review assignee','reopened-reviewer@example.test','unused'),
        ('Pre-patch problem owner','prior-problem@example.test','unused'),
        ('Pre-patch change owner','prior-change@example.test','unused'),
        ('Former owner without membership history','undocumented-owner@example.test','unused')
      RETURNING id, email`);
    await pool.query(`INSERT INTO memberships (user_id, company_id, role) VALUES
      ($2,$1,'technician'), ($3,$1,'technician'), ($4,$1,'technician'), ($5,$1,'technician'), ($6,$1,'technician')`,
      [source.id, priorReviewer.id, reopenedReviewer.id, priorProblemOwner.id, priorChangeOwner.id, undocumentedOwner.id]);
    const { rows: [priorArticle] } = await pool.query(`
      INSERT INTO knowledge_articles (company_id, owner_id, reviewer_id, title, body, visibility, status)
      VALUES ($1,$2,$3,'Pre-patch review','Fictional article content','it_only','review') RETURNING id, title`,
      [source.id, articleOwner.id, priorReviewer.id]);
    const { rows: [reopenedArticle] } = await pool.query(`
      INSERT INTO knowledge_articles (company_id, owner_id, reviewer_id, title, body, visibility, status, published_at)
      VALUES ($1,$2,$3,'Reopened review','Fictional article content','it_only','review','2026-01-01T00:00:00Z')
      RETURNING title, published_at`, [source.id, articleOwner.id, reopenedReviewer.id]);
    await pool.query(`INSERT INTO people_audit (company_id, actor_user_id, target_user_id, action, details)
      VALUES ($1,$2,$3,'person.created','{"role":"technician"}')`, [source.id, manager.id, priorProblemOwner.id]);
    const [legacyArticle] = await createArticle(source.id, manager.id, 'admin', {
      title: 'Legacy reviewer reference', body: 'Fictional article content', visibility: 'it_only',
    });
    await pool.query("UPDATE knowledge_articles SET reviewer_id=$1, status='published', published_at=created_at WHERE id=$2",
      [outsider.id, legacyArticle.id]);

    const { rows: [previewActor, taskAssignee, legacyCustodian, problemOwner, changeOwner] } = await pool.query(`
      INSERT INTO users (name, email, password_hash) VALUES
        ('Former employee importer','employee-importer@example.test','unused'),
        ('Former task assignee','task-assignee@example.test','unused'),
        ('Former legacy custodian','legacy-custodian@example.test','unused'),
        ('Former problem owner','problem-owner@example.test','unused'),
        ('Former change owner','change-owner@example.test','unused')
      RETURNING id, email`);
    await pool.query(`INSERT INTO memberships (user_id, company_id, role) VALUES
      ($2,$1,'it_manager'), ($3,$1,'technician'), ($4,$1,'technician'), ($5,$1,'technician'), ($6,$1,'technician')`,
      [source.id, previewActor.id, taskAssignee.id, legacyCustodian.id, problemOwner.id, changeOwner.id]);
    const employeePreview = await previewImport(source.id, previewActor.id, 'it_manager',
      'email,name,role,department,site,group\npreview@example.test,Preview only,requester,,,', 'employee-preview-only');
    const task = await addTask(source.id, manager.id, 'admin', ticket.id, 'Retained assignment', taskAssignee.id);
    const ownedProblem = await createProblem(source.id, manager.id, 'admin', {
      number: 'PRB-OWNER', title: 'Preserved ownership', description: 'Fictional owner fixture',
    });
    await updateProblem(source.id, manager.id, 'admin', ownedProblem.id, {
      version: ownedProblem.version, ownerId: problemOwner.id.toUpperCase(),
    });
    const ownedChange = await createChange(source.id, manager.id, 'admin', {
      number: 'CHG-OWNER', type: 'normal', title: 'Preserved change owner', description: 'Fictional change',
      risk: 1, implementationPlan: 'Install', testPlan: 'Verify', rollbackPlan: 'Revert',
    });
    await updateChange(source.id, manager.id, 'admin', ownedChange.id, {
      version: ownedChange.version, ownerId: changeOwner.id.toUpperCase(),
    });
    const priorProblem = await createProblem(source.id, manager.id, 'admin', {
      number: 'PRB-PRIOR', title: 'Pre-patch problem owner', description: 'Fictional prior record', ownerId: priorProblemOwner.id,
    });
    await pool.query("DELETE FROM people_audit WHERE action='problem.owner_verified' AND details->>'problemId'=$1", [priorProblem.id]);
    const priorChange = await createChange(source.id, manager.id, 'admin', {
      number: 'CHG-PRIOR', type: 'normal', title: 'Pre-patch change owner', description: 'Fictional prior record',
      ownerId: priorChangeOwner.id, risk: 1, implementationPlan: 'Install', testPlan: 'Verify', rollbackPlan: 'Revert',
    });
    await pool.query("DELETE FROM people_audit WHERE action='change.owner_verified' AND details->>'changeId'=$1", [priorChange.id]);
    await pool.query("UPDATE change_audit SET details=details-'ownerEvidenceRecorded' WHERE change_id=$1", [priorChange.id]);
    const legacyChange = await createChange(source.id, manager.id, 'admin', {
      number: 'CHG-LEGACY', type: 'normal', title: 'Legacy change owner', description: 'Fictional legacy record',
      risk: 1, implementationPlan: 'Install', testPlan: 'Verify', rollbackPlan: 'Revert',
    });
    await pool.query("UPDATE change_audit SET details='{}' WHERE change_id=$1", [legacyChange.id]);
    await pool.query('UPDATE changes SET owner_id=$1 WHERE id=$2', [outsider.id, legacyChange.id]);
    const legacyProblem = await createProblem(source.id, manager.id, 'admin', {
      number: 'PRB-LEGACY', title: 'Legacy owner reference', description: 'Fictional legacy record',
    });
    await pool.query("UPDATE problem_audit SET details='{}' WHERE problem_id=$1", [legacyProblem.id]);
    await pool.query('UPDATE problems SET owner_id=$1 WHERE id=$2', [outsider.id, legacyProblem.id]);
    await pool.query(`INSERT INTO problem_audit (company_id, problem_id, actor_user_id, action, details)
      VALUES ($1,$2,$3,'problem.updated',jsonb_build_object('ownerId',$4::text,'verifiedOwnerId',$4::text,'version',1))`,
      [source.id, legacyProblem.id, manager.id, outsider.id]);
    // Old creation events could have identical empty details with or without owner validation.
    const undocumentedProblem = await createProblem(source.id, manager.id, 'admin', {
      number: 'PRB-UNDOCUMENTED', title: 'Former problem owner', description: 'Fictional legacy record',
      ownerId: undocumentedOwner.id,
    });
    const undocumentedChange = await createChange(source.id, manager.id, 'admin', {
      number: 'CHG-UNDOCUMENTED', type: 'normal', title: 'Former change owner', description: 'Fictional legacy record',
      ownerId: undocumentedOwner.id, risk: 1, implementationPlan: 'Install', testPlan: 'Verify', rollbackPlan: 'Revert',
    });
    await pool.query("DELETE FROM people_audit WHERE company_id=$1 AND target_user_id=$2", [source.id, undocumentedOwner.id]);
    await pool.query("UPDATE change_audit SET details='{}' WHERE change_id=$1", [undocumentedChange.id]);
    const [legacyAsset] = await createAsset(source.id, 'admin', {
      assetTag: 'LEGACY-CUSTODY', type: 'equipment', name: 'Fictional legacy asset',
    });
    await pool.query(`INSERT INTO asset_history
      (company_id, asset_id, actor_user_id, action, from_custodian_id, to_custodian_id, details) VALUES
      ($1,$2,$3,'asset.assigned',NULL,$4,'{}'), ($1,$2,$3,'asset.returned',$4,NULL,'{}')`,
      [source.id, legacyAsset.id, manager.id, legacyCustodian.id]);
    const { rows: [archiver, unarchiver, viewOwner, formOwner, assetImporter] } = await pool.query(`
      INSERT INTO users (name, email, password_hash) VALUES
        ('Former archiver','archiver@example.test','unused'), ('Former unarchiver','unarchiver@example.test','unused'),
        ('Former view owner','view@example.test','unused'), ('Former catalog owner','catalog@example.test','unused'),
        ('Former asset importer','assets@example.test','unused')
      RETURNING id, email`);
    await pool.query(`INSERT INTO memberships (user_id, company_id, role) VALUES
      ($2,$1,'it_manager'), ($3,$1,'it_manager'), ($4,$1,'technician'), ($5,$1,'it_manager'), ($6,$1,'it_manager')`,
      [source.id, archiver.id, unarchiver.id, viewOwner.id, formOwner.id, assetImporter.id]);
    const archive = await archiveTicket(source.id, ticket.id, archiver.id, 'it_manager', 'Fictional archive history');
    await restoreTicket(source.id, ticket.id, unarchiver.id, 'it_manager');
    const view = await saveView(source.id, viewOwner.id, 'Open recovery tickets', { status: 'open' });
    const { rows: [form] } = await pool.query(`
      INSERT INTO catalog_forms (company_id, item_type, version, title, service_owner_id, schema)
      VALUES ($1, 'laptop', 1, 'Legacy catalog form', $2, '{"fields":[]}')
      RETURNING id, item_type AS "itemType", version`, [source.id, formOwner.id]);
    const assetImportKey = 'recovery-asset-preview';
    const assetPreview = await importAssets(source.id, assetImporter.id, 'it_manager', {
      csv: 'assetTag,type,name\nRECOVERY-001,equipment,Recovery fixture laptop', idempotencyKey: assetImportKey,
    });
    assert.equal(assetPreview.applied, false);
    assert.deepEqual(assetPreview.rows.map(({ errors }) => errors), [[]]);
    const importedEmail = 'imported@example.test';
    const batch = await previewImport(source.id, manager.id, 'admin',
      `email,name,role,department,site,group\n${importedEmail},Imported employee,requester,,,`, 'recovery-fixture');
    await applyImport(source.id, manager.id, 'admin', batch.id);
    const { rows: [importedEmployee] } = await pool.query('SELECT id, email FROM users WHERE email=$1', [importedEmail]);
    const earlierBackup = await backupCompany(source.id, backupAdmin.id, 'admin');
    assert.deepEqual(earlierBackup.manifest.warnings?.[0]?.records, [
      { type: 'problem', number: legacyProblem.number },
      { type: 'change', number: legacyChange.number },
    ]);
    const formerUsers = [replier, noteAuthor, uploader, problemCreator, problemEditor, problemLinker, backupAdmin,
      articleOwner, articleReviewer, exporter, importedEmployee, archiver, unarchiver, viewOwner, formOwner, assetImporter,
      previewActor, taskAssignee, legacyCustodian, problemOwner, changeOwner, priorReviewer, reopenedReviewer,
      priorProblemOwner, priorChangeOwner];
    const removedUserIds = [...formerUsers.map(({ id }) => id), undocumentedOwner.id];
    const removed = await pool.query('DELETE FROM memberships WHERE company_id=$1 AND user_id=ANY($2::uuid[])',
      [source.id, removedUserIds]);
    assert.equal(removed.rowCount, removedUserIds.length);

    await pool.query(`INSERT INTO routing_rules (company_id, name, target_assignee_id, target_group_id) VALUES
      ($1,'Foreign targets',$2,$3), ($1,'Inactive membership',$4,$7), ($1,'Inactive account',$5,NULL),
      ($1,'Non-staff member',$6,NULL), ($1,'Valid targets',$8,$7)`,
      [source.id, outsider.id, outsideQueue.id, inactiveMember.id, inactiveAccount.id, requester.id, queue.id, manager.id]);
    const legacy = await backupCompany(source.id, manager.id, 'admin');
    assert.equal(legacy.manifest.tables.users.some(({ id }) => id === outsider.id), false);
    for (const value of [outsider.name, outsider.email, outsideQueue.id]) {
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
    assert.equal(backup.manifest.tables.users.some(({ id }) => [outsider.id, undocumentedOwner.id].includes(id)), false);
    const [warning] = backup.manifest.warnings;
    assert.equal(backup.manifest.warnings.length, 1);
    assert.equal(warning.code, 'unverified_owner_assignments');
    assert.match(warning.message, /restore without owners/);
    assert.deepEqual(warning.records.toSorted((a, b) => a.number.localeCompare(b.number)), [
      { type: 'change', number: legacyChange.number },
      { type: 'change', number: undocumentedChange.number },
      { type: 'problem', number: legacyProblem.number },
      { type: 'problem', number: undocumentedProblem.number },
    ]);
    for (const user of formerUsers) {
      const profile = backup.manifest.tables.users.find(({ id }) => id === user.id);
      assert.equal(profile?.email, user.email);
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
    const { rows: [restoredAttachment] } = await pool.query(`
      SELECT attachment.id, attachment.filename, attachment.uploaded_by, audit.actor_user_id
      FROM ticket_attachments attachment
      JOIN tickets ticket ON ticket.id=attachment.ticket_id
      JOIN ticket_audit audit ON audit.company_id=ticket.company_id AND audit.ticket_id=ticket.id
        AND audit.action='ticket.attachment_added' AND audit.details->>'attachmentId'=attachment.id::text
      WHERE ticket.company_id=$1`, [restored.company]);
    assert.notEqual(restoredAttachment.id, attachment.id);
    assert.equal(restoredAttachment.filename, attachment.filename);
    assert.equal(restoredAttachment.uploaded_by, uploader.id);
    assert.equal(restoredAttachment.actor_user_id, uploader.id);
    assert.equal(restored.attachmentsVerified, 1);
    assert.deepEqual(restored.attachmentChecksums, [{
      attachmentId: restoredAttachment.id,
      sha256: createHash('sha256').update(content).digest('hex'),
      bytes: content.length,
    }]);
    const { rows: restoredProblemAudit } = await pool.query(`
      SELECT audit.action, audit.problem_id, audit.actor_user_id FROM problem_audit audit
      JOIN problems problem ON problem.id=audit.problem_id AND problem.company_id=audit.company_id
      WHERE problem.company_id=$1 AND problem.number=$2`,
      [restored.company, problem.number]);
    assert.ok(restoredProblemAudit.every(({ problem_id }) => problem_id !== problem.id));
    assert.deepEqual(Object.fromEntries(restoredProblemAudit.map(({ action, actor_user_id }) => [action, actor_user_id])), {
      'problem.created': problemCreator.id,
      'problem.updated': problemEditor.id,
      'problem.ticket_linked': problemLinker.id,
    });
    const { rows: restoredBackupAudit } = await pool.query(`
      SELECT actor_user_id FROM people_audit
      WHERE company_id=$1 AND action='recovery.backup_created' AND details->>'checksum'=$2`,
      [restored.company, earlierBackup.checksum]);
    assert.deepEqual(restoredBackupAudit, [{ actor_user_id: backupAdmin.id }]);
    const { rows: restoredArticles } = await pool.query(
      'SELECT owner_id, reviewer_id FROM knowledge_articles WHERE company_id=$1 AND title=$2',
      [restored.company, article.title]);
    assert.deepEqual(restoredArticles, [{ owner_id: articleOwner.id, reviewer_id: articleReviewer.id }]);
    const { rows: restoredPriorArticles } = await pool.query(
      'SELECT status, reviewer_id FROM knowledge_articles WHERE company_id=$1 AND title=$2',
      [restored.company, priorArticle.title]);
    assert.deepEqual(restoredPriorArticles, [{ status: 'review', reviewer_id: priorReviewer.id }]);
    const { rows: restoredReopenedArticles } = await pool.query(
      'SELECT status, reviewer_id, published_at FROM knowledge_articles WHERE company_id=$1 AND title=$2',
      [restored.company, reopenedArticle.title]);
    assert.deepEqual(restoredReopenedArticles, [{
      status: 'review', reviewer_id: reopenedReviewer.id, published_at: reopenedArticle.published_at,
    }]);
    const { rows: restoredLegacyArticles } = await pool.query(
      'SELECT reviewer_id FROM knowledge_articles WHERE company_id=$1 AND title=$2',
      [restored.company, legacyArticle.title]);
    assert.deepEqual(restoredLegacyArticles, [{ reviewer_id: null }]);
    const { rows: restoredEmployeePreview } = await pool.query(
      'SELECT actor_user_id, applied_at FROM employee_imports WHERE company_id=$1 AND idempotency_key=$2',
      [restored.company, employeePreview.idempotencyKey]);
    assert.deepEqual(restoredEmployeePreview, [{ actor_user_id: previewActor.id, applied_at: null }]);
    const { rows: restoredTasks } = await pool.query(`
      SELECT task.assignee_id FROM ticket_tasks task
      JOIN tickets ticket ON ticket.id=task.ticket_id
      WHERE ticket.company_id=$1 AND task.title=$2`, [restored.company, task.title]);
    assert.deepEqual(restoredTasks, [{ assignee_id: taskAssignee.id }]);
    const { rows: restoredProblemOwners } = await pool.query(
      'SELECT number, owner_id FROM problems WHERE company_id=$1 AND number=ANY($2::text[]) ORDER BY number',
      [restored.company, [ownedProblem.number, priorProblem.number, legacyProblem.number, undocumentedProblem.number]]);
    assert.deepEqual(restoredProblemOwners, [
      { number: legacyProblem.number, owner_id: null },
      { number: ownedProblem.number, owner_id: problemOwner.id },
      { number: priorProblem.number, owner_id: priorProblemOwner.id },
      { number: undocumentedProblem.number, owner_id: null },
    ]);
    const { rows: restoredChangeOwners } = await pool.query(
      'SELECT number, owner_id FROM changes WHERE company_id=$1 AND number=ANY($2::text[]) ORDER BY number',
      [restored.company, [ownedChange.number, priorChange.number, legacyChange.number, undocumentedChange.number]]);
    assert.deepEqual(restoredChangeOwners, [
      { number: legacyChange.number, owner_id: null },
      { number: ownedChange.number, owner_id: changeOwner.id },
      { number: priorChange.number, owner_id: priorChangeOwner.id },
      { number: undocumentedChange.number, owner_id: null },
    ]);
    const { rows: restoredCustody } = await pool.query(`
      SELECT history.action, history.from_custodian_id, history.to_custodian_id FROM asset_history history
      JOIN assets asset ON asset.id=history.asset_id AND asset.company_id=history.company_id
      WHERE history.company_id=$1 AND asset.asset_tag=$2 ORDER BY history.action`, [restored.company, legacyAsset.assetTag]);
    assert.deepEqual(restoredCustody, [
      { action: 'asset.assigned', from_custodian_id: null, to_custodian_id: legacyCustodian.id },
      { action: 'asset.returned', from_custodian_id: legacyCustodian.id, to_custodian_id: null },
    ]);
    const { rows: restoredExports } = await pool.query(
      "SELECT actor_user_id FROM report_exports WHERE company_id=$1 AND report_type='tickets'", [restored.company]);
    assert.deepEqual(restoredExports, [{ actor_user_id: exporter.id }]);
    const { rows: restoredArchives } = await pool.query(`
      SELECT archive.archived_by, archive.restored_by FROM archived_tickets archive
      JOIN tickets ticket ON ticket.id=archive.ticket_id AND ticket.company_id=archive.company_id
      WHERE archive.company_id=$1 AND archive.reason=$2 AND archive.restored_at IS NOT NULL`,
      [restored.company, archive.reason]);
    assert.deepEqual(restoredArchives, [{ archived_by: archiver.id, restored_by: unarchiver.id }]);
    const { rows: restoredViews } = await pool.query(
      'SELECT user_id, filters FROM ticket_views WHERE company_id=$1 AND name=$2', [restored.company, view.name]);
    assert.deepEqual(restoredViews, [{ user_id: viewOwner.id, filters: view.filters }]);
    const { rows: restoredForms } = await pool.query(
      'SELECT service_owner_id, requires_configured_owner FROM catalog_forms WHERE company_id=$1 AND item_type=$2 AND version=$3',
      [restored.company, form.itemType, form.version]);
    assert.deepEqual(restoredForms, [{ service_owner_id: null, requires_configured_owner: true }]);
    const { rows: [recoveryAudit] } = await pool.query(
      "SELECT details FROM people_audit WHERE company_id=$1 AND action='recovery.restored'", [restored.company]);
    assert.ok(recoveryAudit.details.snapshotCatalogFormOwners.some((entry) =>
      entry.id === form.id && entry.service_owner_id === formOwner.id));
    const { rows: restoredAssetPreviews } = await pool.query(
      'SELECT actor_user_id, applied_at FROM asset_imports WHERE company_id=$1 AND idempotency_key=$2',
      [restored.company, assetImportKey]);
    assert.deepEqual(restoredAssetPreviews, [{ actor_user_id: assetImporter.id, applied_at: null }]);
    const { rows: restoredImportAudit } = await pool.query(`
      SELECT audit.target_user_id FROM people_audit audit
      JOIN employee_imports batch ON batch.company_id=audit.company_id AND batch.id::text=audit.details->>'batchId'
      WHERE audit.company_id=$1 AND audit.action='person.awaiting_invitation' AND batch.idempotency_key=$2`,
      [restored.company, batch.idempotencyKey]);
    assert.deepEqual(restoredImportAudit, [{ target_user_id: importedEmployee.id }]);
    const { rows: restoredFormerMemberships } = await pool.query(
      'SELECT user_id FROM memberships WHERE company_id=$1 AND user_id=ANY($2::uuid[])', [restored.company, removedUserIds]);
    assert.deepEqual(restoredFormerMemberships, []);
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
