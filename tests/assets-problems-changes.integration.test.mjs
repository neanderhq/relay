import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { fixture } from './integration-support.mjs';
import { ConflictError } from '../lib/validation.ts';
import { createArticle, editArticle } from '../lib/knowledge/service.ts';
import { createAsset, importAssets, transferAsset, listAssets, exportAssets, getAsset, updateAsset, createService } from '../lib/assets/service.ts';
import { tickSla } from '../lib/sla/service.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { updatePerson } from '../lib/people/service.ts';
import { createProblem, getProblem, linkProblemTicket, listProblems, updateProblem } from '../lib/problems/service.ts';
import { createChange, approveChange, updateChange, listChanges } from '../lib/changes/service.ts';
import { addTask, createTicket, updateTicket } from '../lib/tickets/service.ts';
import { createSession } from '../lib/auth/service.ts';
import { addCatalogTask, createCatalogRequest } from '../lib/catalog/service.ts';
import { GET as getAssetRoute, PATCH as patchAssetRoute } from '../app/api/assets/[assetId]/route.ts';
import { GET as getTicketRoute } from '../app/api/tickets/[ticketId]/route.ts';
import { GET as getProblemRoute } from '../app/api/problems/[problemId]/route.ts';
import { GET as getChangeRoute } from '../app/api/changes/[changeId]/route.ts';
import { PATCH as patchArticleRoute } from '../app/api/knowledge/[articleId]/route.ts';
import { GET as getCatalogRoute } from '../app/api/catalog/[requestId]/route.ts';
import { GET as getAssetExportRoute } from '../app/api/assets/route.ts';
import { GET as getReportExportRoute } from '../app/api/reports/export/route.ts';
import { GET as getTicketsRoute } from '../app/api/tickets/route.ts';
import { GET as getHelpRoute } from '../app/api/help/route.ts';

process.env.RELAY_QUEUE_SECRET = 'isolated-integration-test-queue-secret-32-characters';

registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'next/headers' ? 'next/headers.js' : specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('/next/headers.js')) return { format: 'module', source: "export async function cookies() { return { get: () => ({ value: globalThis.__relayTestSession }) }; }", shortCircuit: true };
    return nextLoad(url, context);
  },
});

test('PostgreSQL custody conflicts, problem isolation and material change reapproval', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  const tickWithLock = async () => { const deadline = Date.now() + 5000; while (Date.now() < deadline) { const result = await tickSla(); if (result.locked) return result; await new Promise((resolve) => setTimeout(resolve, 10)); } assert.fail('SLA tick remained locked by another integration fixture'); };
  const otherManager = await addUser('it_manager', otherCompanyId);
  const otherManagerSession = await createSession(otherManager.id);
  const otherRequester = await addUser('requester', otherCompanyId);
  const otherRequesterSession = await createSession(otherRequester.id);
  const companyAManagerSession = await createSession(userId);
  const [asset] = await createAsset(companyId, 'it_manager', { assetTag: 'CI-001', type: 'equipment', name: 'Laptop' });
  const crossCompanyTicket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Tenant boundary', description: 'Must stay in original company', impact: 3, urgency: 3 });
  const linkedTicketForeign = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Valid foreign link target', description: 'Separate company A ticket', impact: 2, urgency: 2 });
  const problemForeign = await createProblem(companyId, userId, 'it_manager', { number: 'PR-FOREIGN-CHECK', title: 'Foreign only problem', description: 'Company A record' });
  const changeForeign = await createChange(companyId, userId, 'it_manager', { number: 'CH-FOREIGN-CHECK', title: 'Foreign only change', description: 'Company A record', type: 'normal', risk: 2, implementationPlan: 'Do it', testPlan: 'Check it', rollbackPlan: 'Undo it' });
  const [articleForeign] = await createArticle(companyId, userId, 'it_manager', { title: 'Foreign only article', body: 'Company A record', visibility: 'it_only' });
  await addUser('technician', companyId);
  const catalogForeign = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', { model: 'Foreign Laptop', startDate: '2027-01-01', reason: 'Foreign-only fixture' });
  await sql`update catalog_requests set status='approved' where id=${catalogForeign.id}`;
  const catalogTaskForeign = await addCatalogTask(companyId, userId, 'it_manager', catalogForeign.id, 'Prepare foreign laptop');
  await sql`update catalog_approvals set decision='approved', decision_by=${userId}, decision_at=now() where request_id=${catalogForeign.id}`;
  await sql`insert into ticket_satisfaction (company_id, ticket_id, respondent_id, rating, comment) values (${companyId}, ${crossCompanyTicket.id}, ${requesterId}, 5, 'Company A only')`;
  const ticketTaskForeign = await addTask(companyId, userId, 'it_manager', crossCompanyTicket.id, 'Prepare foreign ticket');
  const attachmentsRoute = await import('../app/api/tickets/[ticketId]/attachments/route.ts');
  const companyAAttachmentForm = new FormData(); companyAAttachmentForm.set('file', new File(['company A attachment'], 'company-a.txt', { type: 'text/plain' }));
  const companyAAttachmentResponse = await attachmentsRoute.POST(new Request(`http://localhost/api/tickets/${crossCompanyTicket.id}/attachments?companyId=${companyId}`, { method: 'POST', headers: { cookie: `relay_session=${encodeURIComponent(companyAManagerSession)}` }, body: companyAAttachmentForm }), { params: Promise.resolve({ ticketId: crossCompanyTicket.id }) });
  assert.equal(companyAAttachmentResponse.status, 201, 'company A must create the real attachment fixture');
  const { attachment: companyAAttachment } = await companyAAttachmentResponse.json();
  const foreignTargets = [
    ['asset', asset.id, getAssetRoute, { assetId: asset.id }, `/api/assets/${asset.id}`],
    ['ticket', crossCompanyTicket.id, getTicketRoute, { ticketId: crossCompanyTicket.id }, `/api/tickets/${crossCompanyTicket.id}`],
    ['problem', problemForeign.id, getProblemRoute, { problemId: problemForeign.id }, `/api/problems/${problemForeign.id}`],
    ['change', changeForeign.id, getChangeRoute, { changeId: changeForeign.id }, `/api/changes/${changeForeign.id}`],
    ['catalog request', catalogForeign.id, getCatalogRoute, { requestId: catalogForeign.id }, `/api/catalog/${catalogForeign.id}`],
  ];
  for (const [kind, id, route, params, endpoint] of foreignTargets) {
    const response = await route(new Request(`http://localhost${endpoint}?companyId=${otherCompanyId}`, { headers: { cookie: `relay_session=${encodeURIComponent(otherManagerSession)}` } }), { params: Promise.resolve(params) });
    assert.equal(response.status, 404, `${kind} ${id} must be hidden as not found`);
  }
  const foreignArticleDenied = await patchArticleRoute(new Request(`http://localhost/api/knowledge/${articleForeign.id}?companyId=${otherCompanyId}`, { method: 'PATCH', headers: { cookie: `relay_session=${encodeURIComponent(otherManagerSession)}`, 'content-type': 'application/json' }, body: JSON.stringify({ version: articleForeign.version, title: 'Changed by another company', body: 'No access', visibility: 'it_only' }) }), { params: Promise.resolve({ articleId: articleForeign.id }) });
  assert.equal(foreignArticleDenied.status, 404, `knowledge article ${articleForeign.id} must be hidden as not found`);
  const foreignPerson = userId;
  const routeChecks = [
    ['../app/api/assets/[assetId]/route.ts', asset.id, { assetId: asset.id }, ['GET', 'PATCH', 'POST'], '/api/assets', { version: asset.version, name: 'Foreign edit', expectedCustodianId: null }],
    ['../app/api/catalog/[requestId]/route.ts', catalogForeign.id, { requestId: catalogForeign.id }, ['GET', 'PATCH'], '/api/catalog', { action: 'cancel', reason: 'foreign' }],
    ['../app/api/catalog/[requestId]/approvals/route.ts', catalogForeign.id, { requestId: catalogForeign.id }, ['POST'], '/api/catalog', { action: 'approved', stage: 'manager', decision: 'approved', revision: 1 }],
    ['../app/api/catalog/[requestId]/tasks/route.ts', catalogForeign.id, { requestId: catalogForeign.id }, ['POST', 'PATCH'], '/api/catalog', { title: 'Foreign task', taskId: catalogTaskForeign.id, status: 'completed' }],
    ['../app/api/changes/[changeId]/route.ts', changeForeign.id, { changeId: changeForeign.id }, ['GET', 'PATCH'], '/api/changes', { version: changeForeign.version, decision: 'approved' }],
    ['../app/api/knowledge/[articleId]/route.ts', articleForeign.id, { articleId: articleForeign.id }, ['PATCH'], '/api/knowledge', { version: articleForeign.version, title: 'Foreign edit', body: 'No access', visibility: 'it_only' }],
    ['../app/api/people/[userId]/route.ts', foreignPerson, { userId: foreignPerson }, ['PATCH'], '/api/people', { name: 'Foreign edit' }],
    ['../app/api/problems/[problemId]/route.ts', problemForeign.id, { problemId: problemForeign.id }, ['GET', 'PATCH'], '/api/problems', { version: problemForeign.version, title: 'Foreign edit' }],
    ['../app/api/tickets/[ticketId]/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['GET', 'PATCH'], '/api/tickets', { version: crossCompanyTicket.version, resolution: 'foreign' }],
    ['../app/api/tickets/[ticketId]/archive/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST', 'DELETE'], '/api/tickets', { reason: 'foreign' }],
    ['../app/api/tickets/[ticketId]/attachments/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST'], '/api/tickets', null],
    ['../app/api/tickets/[ticketId]/attachments/[attachmentId]/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id, attachmentId: companyAAttachment.id }, ['GET'], '/api/tickets', null],
    ['../app/api/tickets/[ticketId]/links/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST'], '/api/tickets', { linkedTicketId: linkedTicketForeign.id, relation: 'related' }],
    ['../app/api/tickets/[ticketId]/messages/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST'], '/api/tickets', { body: 'foreign' }],
    ['../app/api/tickets/[ticketId]/satisfaction/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST'], '/api/tickets', { rating: 5 }],
    ['../app/api/tickets/[ticketId]/sla/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['GET'], '/api/tickets', null],
    ['../app/api/tickets/[ticketId]/tasks/route.ts', crossCompanyTicket.id, { ticketId: crossCompanyTicket.id }, ['POST', 'PATCH'], '/api/tickets', { title: 'Foreign task', taskId: ticketTaskForeign.id, status: 'completed' }],
  ];
  for (const [modulePath, id, params, methods, prefix, payload] of routeChecks) {
    const handlers = await import(modulePath);
    for (const method of methods) {
      const url = `http://localhost${prefix}/${id}?companyId=${otherCompanyId}`;
      const headers = { cookie: `relay_session=${encodeURIComponent(otherManagerSession)}` };
      let request;
      if (modulePath.includes('/attachments/route')) {
        const form = new FormData(); form.set('file', new File(['x'], 'foreign.txt', { type: 'text/plain' }));
        request = new Request(url, { method, headers, body: form });
      } else if (payload && method !== 'GET') request = new Request(url, { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      else request = new Request(url, { method, headers });
      const response = await handlers[method](request, { params: Promise.resolve(params) });
      assert.equal(response.status, 404, `${modulePath} ${method} foreign id ${id} must be hidden as not found`);
    }
  }
  const auditExportRoute = await import('../app/api/reports/export/audit/route.ts');
  const signedOutAuditExport = await auditExportRoute.GET(new Request(`http://localhost/api/reports/export/audit?companyId=${companyId}&recordId=${crossCompanyTicket.id}`));
  assert.equal(signedOutAuditExport.status, 401, 'signed-out audit export must return unauthorized');
  const auditExport = await auditExportRoute.GET(new Request(`http://localhost/api/reports/export/audit?companyId=${companyId}&recordId=${crossCompanyTicket.id}`, { headers: { cookie: `relay_session=${encodeURIComponent(otherManagerSession)}` } }));
  assert.equal(auditExport.status, 403, `audit export for company A must be forbidden to a company B member`);
  const exportHeaders = { cookie: `relay_session=${encodeURIComponent(otherManagerSession)}` };
  globalThis.__relayTestSession = otherManagerSession;
  const scopedListChecks = [
    ['changes', '../app/api/changes/route.ts', changeForeign.id],
    ['problems', '../app/api/problems/route.ts', problemForeign.id],
    ['knowledge', '../app/api/knowledge/route.ts', articleForeign.id],
    ['catalog', '../app/api/catalog/route.ts', catalogForeign.id],
  ];
  for (const [kind, modulePath, foreignId] of scopedListChecks) {
    const route = await import(modulePath);
    const response = await route.GET(new Request(`http://localhost/api/${kind}?companyId=${otherCompanyId}`, { headers: exportHeaders }));
    assert.equal(response.status, 200, `${kind} list should be available to company B staff`);
    assert.equal(JSON.stringify(await response.json()).includes(foreignId), false, `${kind} list must not expose company A records`);
  }
  const approvalsReport = await (await import('../app/api/reports/approvals/route.ts')).GET(new Request(`http://localhost/api/reports/approvals?companyId=${otherCompanyId}`, { headers: exportHeaders }));
  assert.equal(approvalsReport.status, 200);
  assert.equal((await approvalsReport.json()).total, 0, 'company B approval report must not include company A approvals');
  globalThis.__relayTestSession = otherRequesterSession;
  const requesterApprovalsReport = await (await import('../app/api/reports/approvals/route.ts')).GET(new Request(`http://localhost/api/reports/approvals?companyId=${otherCompanyId}`, { headers: { cookie: `relay_session=${encodeURIComponent(otherRequesterSession)}` } }));
  assert.equal(requesterApprovalsReport.status, 403, 'requesters are forbidden from approval reports');
  globalThis.__relayTestSession = otherManagerSession;
  const satisfactionReport = await (await import('../app/api/reports/satisfaction/route.ts')).GET(new Request(`http://localhost/api/reports/satisfaction?companyId=${otherCompanyId}`, { headers: exportHeaders }));
  assert.equal(satisfactionReport.status, 200);
  assert.equal((await satisfactionReport.json()).responses, 0, 'company B satisfaction report must not include company A responses');
  globalThis.__relayTestSession = otherRequesterSession;
  const requesterSatisfactionReport = await (await import('../app/api/reports/satisfaction/route.ts')).GET(new Request(`http://localhost/api/reports/satisfaction?companyId=${otherCompanyId}`, { headers: { cookie: `relay_session=${encodeURIComponent(otherRequesterSession)}` } }));
  assert.equal(requesterSatisfactionReport.status, 403, 'requesters are forbidden from satisfaction reports');
  globalThis.__relayTestSession = otherManagerSession;
  const backup = await (await import('../app/api/recovery/backup/route.ts')).POST(new Request(`http://localhost/api/recovery/backup?companyId=${otherCompanyId}`, { method: 'POST', headers: exportHeaders }));
  assert.equal(backup.status, 403, 'only company administrators may create a backup');
  const companyBAuditExport = await (await import('../app/api/reports/export/audit/route.ts')).GET(new Request(`http://localhost/api/reports/export/audit?companyId=${otherCompanyId}`, { headers: exportHeaders }));
  assert.equal(companyBAuditExport.status, 200);
  assert.doesNotMatch(await companyBAuditExport.text(), new RegExp(`${crossCompanyTicket.id}|${changeForeign.id}|${problemForeign.id}|${catalogForeign.id}`), 'company B audit export must not contain company A records');
  const assetCsv = await getAssetExportRoute(new Request(`http://localhost/api/assets?companyId=${otherCompanyId}&export=csv`, { headers: exportHeaders }));
  assert.equal(assetCsv.status, 200); assert.doesNotMatch(await assetCsv.text(), /CI-001|Laptop/);
  const reportCsv = await getReportExportRoute(new Request(`http://localhost/api/reports/export?companyId=${otherCompanyId}`, { headers: exportHeaders }));
  assert.equal(reportCsv.status, 200); assert.doesNotMatch(await reportCsv.text(), /Tenant boundary|Must stay in original company/);
  const search = await getTicketsRoute(new Request(`http://localhost/api/tickets?companyId=${otherCompanyId}&q=Tenant%20boundary`, { headers: exportHeaders }));
  assert.equal(search.status, 200); assert.equal((await search.json()).tickets.length, 0);
  const helpSearch = await getHelpRoute(new Request(`http://localhost/api/help?companyId=${otherCompanyId}&q=Foreign%20only%20article`, { headers: exportHeaders }));
  assert.equal(helpSearch.status, 200); assert.equal(JSON.stringify(await helpSearch.json()).includes(articleForeign.id), false);
  await assert.rejects(() => createAsset(companyId, 'it_manager', { assetTag: 'CI-001', type: 'equipment', name: 'Duplicate' }), /unique|duplicate/i);
  await transferAsset(companyId, userId, 'it_manager', asset.id, userId, null);
  await assert.rejects(() => transferAsset(companyId, userId, 'it_manager', asset.id, null, null), /custody changed/);
  await transferAsset(companyId, userId, 'it_manager', asset.id, null, userId);
  const history = await sql`select * from asset_history where asset_id = ${asset.id}`;
  assert.equal(history.length, 2);
  assert.deepEqual(new Set(history.map((row) => row.action)), new Set(['assign', 'return']));
  const transferTech = await addUser('technician'); const transferTech2 = await addUser('technician');
  await transferAsset(companyId, userId, 'it_manager', asset.id, transferTech.id, null);
  await transferAsset(companyId, userId, 'it_manager', asset.id, transferTech2.id, transferTech.id);
  await transferAsset(companyId, userId, 'it_manager', asset.id, null, transferTech2.id);
  assert.equal((await getAsset(companyId, userId, 'it_manager', asset.id)).history.length, 5);
  await assert.rejects(() => getAsset(otherCompanyId, userId, 'it_manager', asset.id), /Asset not found/);
  const detailAsset = (await createAsset(companyId, 'it_manager', { assetTag: 'CI-HISTORY', type: 'equipment', name: 'History asset' }))[0];
  await transferAsset(companyId, userId, 'it_manager', detailAsset.id, transferTech.id, null);
  await transferAsset(companyId, userId, 'it_manager', detailAsset.id, transferTech2.id, transferTech.id);
  await transferAsset(companyId, userId, 'it_manager', detailAsset.id, null, transferTech2.id);
  assert.deepEqual((await getAsset(companyId, userId, 'it_manager', detailAsset.id)).history.map((row) => row.action), ['assign', 'transfer', 'return']);
  await assert.rejects(() => getAsset(companyId, requesterId, 'requester', detailAsset.id), /Asset not found/);
  const [foreignService] = await createService(otherCompanyId, 'it_manager', { name: 'Foreign service', description: 'Other company' });
  await assert.rejects(() => updateAsset(companyId, userId, 'it_manager', asset.id, { version: asset.version, serviceId: foreignService.id }), /Service not found/);
  await assert.rejects(() => updateAsset(companyId, userId, 'it_manager', asset.id, { version: asset.version, warrantyExpires: '2026-02-31' }), /valid YYYY-MM-DD/);
  const [ownService] = await createService(companyId, 'it_manager', { name: 'Own service', description: 'Company service' });
  const races = await Promise.allSettled([updateAsset(companyId, userId, 'it_manager', asset.id, { version: asset.version, serviceId: ownService.id, warrantyExpires: '2027-03-01' }), updateAsset(companyId, userId, 'it_manager', asset.id, { version: asset.version, serviceId: ownService.id, warrantyExpires: '2027-03-01' })]);
  assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1); assert.ok(races.some((r) => r.status === 'rejected' && r.reason instanceof ConflictError));
  const updatedAsset = (await getAsset(companyId, userId, 'it_manager', asset.id)).asset;
  assert.equal(updatedAsset.serviceId, ownService.id); assert.equal(updatedAsset.warrantyExpires, '2027-03-01');
  const assetSession = await createSession(userId);
  const patchRequest = () => patchAssetRoute(new Request(`http://localhost/api/assets/${asset.id}?companyId=${companyId}`, { method: 'PATCH', headers: { cookie: `relay_session=${encodeURIComponent(assetSession)}`, 'content-type': 'application/json' }, body: JSON.stringify({ version: updatedAsset.version, serviceId: ownService.id }) }), { params: Promise.resolve({ assetId: asset.id }) });
  const patchRace = await Promise.all([patchRequest(), patchRequest()]);
  assert.deepEqual(patchRace.map((response) => response.status).sort(), [200, 409]);
  const updatedDetails = (await getAsset(companyId, userId, 'it_manager', asset.id)).history.at(-1);
  assert.equal(updatedDetails.action, 'updated'); assert.equal(updatedDetails.details.serviceId, ownService.id);
  await assert.rejects(() => updateAsset(companyId, requesterId, 'requester', asset.id, { serviceId: ownService.id }), /Only IT staff/);
  const preview = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\r\nCI-002,equipment,"Laptop, spare"', idempotencyKey: 'assets-ci-import' });
  assert.equal(preview.applied, false); assert.equal(preview.rows[0].errors.length, 0);
  await assert.rejects(() => importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\nCI-002,equipment,Changed', idempotencyKey: 'assets-ci-import' }), /different CSV content/);
  const concurrent = await Promise.all([importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\nCI-CONCURRENT,equipment,Concurrent', idempotencyKey: 'assets-ci-concurrent' }), importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\nCI-CONCURRENT,equipment,Concurrent', idempotencyKey: 'assets-ci-concurrent' })]);
  assert.equal(concurrent[0].importId, concurrent[1].importId);
  const applied = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\r\nCI-002,equipment,"Laptop, spare"', idempotencyKey: 'assets-ci-import', apply: true });
  assert.equal(applied.applied, true);
  assert.equal((await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\r\nCI-002,equipment,"Laptop, spare"', idempotencyKey: 'assets-ci-import', apply: true })).applied, true);
  assert.equal((await listAssets(otherCompanyId, userId, 'it_manager')).length, 0);
  const formulaCsv = 'assetTag,type,name\nCI-FORMULA,equipment,"=HYPERLINK(""x"")"';
  const formula = await importAssets(companyId, userId, 'it_manager', { csv: formulaCsv, idempotencyKey: 'assets-ci-formula' });
  assert.match(formula.rows[0].errors.join(' '), /formula-like/);
  await assert.rejects(() => importAssets(companyId, userId, 'it_manager', { csv: formulaCsv, idempotencyKey: 'assets-ci-formula', apply: true }), /Fix import row errors/);
  const malformed = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\nCI-SHORT,equipment', idempotencyKey: 'assets-ci-short' });
  assert.match(malformed.rows[0].errors.join(' '), /Wrong number of columns/);
  const extra = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name\nCI-EXTRA,equipment,Extra,value', idempotencyKey: 'assets-ci-extra' });
  assert.match(extra.rows[0].errors.join(' '), /Wrong number of columns/);
  const invalidDate = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name,warrantyExpires\nCI-BAD-DATE,equipment,Date,2027-02-31', idempotencyKey: 'assets-ci-date' });
  assert.match(invalidDate.rows[0].errors.join(' '), /Invalid date/);
  const managerEmail = (await sql`select email from users where id=${userId}`)[0].email;
  const unassignedCustodian = await importAssets(companyId, userId, 'it_manager', { csv: `assetTag,type,name,status,custodianEmail\nCI-STATUS,equipment,Status,in_stock,${managerEmail}`, idempotencyKey: 'assets-ci-status' });
  assert.match(unassignedCustodian.rows[0].errors.join(' '), /Custodian requires assigned status/);
  const exportSource = await createAsset(companyId, 'it_manager', { assetTag: 'CI-EXPORT', type: 'equipment', name: 'Exported', status: 'in_repair', warrantyExpires: '2027-01-31' });
  const exported = await exportAssets(companyId, 'it_manager', ['assetTag', 'type', 'name', 'status', 'warrantyExpires']);
  const crossCompanyPreview = await importAssets(otherCompanyId, userId, 'it_manager', { csv: exported, idempotencyKey: 'assets-ci-cross-company' });
  const exportedRow = crossCompanyPreview.rows.find((row) => row.values.assetTag === exportSource[0].assetTag);
  assert.equal(exportedRow.errors.length, 0); assert.equal(exportedRow.values.status, 'in_repair'); assert.equal(exportedRow.values.warrantyExpires, '2027-01-31');
  await importAssets(otherCompanyId, userId, 'it_manager', { csv: exported, idempotencyKey: 'assets-ci-cross-company', apply: true });
  const importedExport = (await listAssets(otherCompanyId, userId, 'it_manager')).find((row) => row.assetTag === exportSource[0].assetTag);
  assert.equal(importedExport.status, 'in_repair'); assert.equal(importedExport.warrantyExpires, '2027-01-31');
  const assignedWithoutCustodian = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name,status\nCI-NOCUST,equipment,X,assigned', idempotencyKey: 'assets-ci-no-custodian' });
  assert.match(assignedWithoutCustodian.rows[0].errors.join(' '), /Assigned assets require a custodian/);
  const foreignCustodian = await importAssets(companyId, userId, 'it_manager', { csv: `assetTag,type,name,status,custodianEmail\nCI-FOREIGN,equipment,Foreign,assigned,${transferTech.email}`, idempotencyKey: 'assets-ci-custodian-source' });
  assert.equal(foreignCustodian.rows[0].errors.length, 0); assert.equal(foreignCustodian.rows[0].values.custodianId, transferTech.id);
  const foreignCustodianInOtherCompany = await importAssets(otherCompanyId, userId, 'it_manager', { csv: `assetTag,type,name,status,custodianEmail\nCI-FOREIGN-B,equipment,Foreign,assigned,${transferTech.email}`, idempotencyKey: 'assets-ci-custodian-other' });
  assert.match(foreignCustodianInOtherCompany.rows[0].errors.join(' '), /Custodian not found/);
  const [companySite] = await sql`insert into sites(company_id,name) values(${companyId},'CSV site') returning id`;
  const [csvService] = await createService(companyId, 'it_manager', { name: 'CSV service', description: 'CSV mapping' });
  const [linkedAsset] = await createAsset(companyId, 'it_manager', { assetTag: 'CI-LINKED', type: 'equipment', name: 'Linked', status: 'assigned', custodianId: transferTech.id, siteId: companySite.id, serviceId: csvService.id });
  const linkedExport = await exportAssets(companyId, 'it_manager', ['assetTag', 'type', 'name', 'status', 'custodianEmail', 'site', 'service']);
  assert.ok(linkedExport.includes(transferTech.email)); assert.ok(linkedExport.includes('CSV site')); assert.ok(linkedExport.includes('CSV service'));
  const linkedRoundTrip = await importAssets(companyId, userId, 'it_manager', { csv: linkedExport, idempotencyKey: 'assets-ci-linked-roundtrip' });
  const linkedRow = linkedRoundTrip.rows.find((row) => row.values.assetTag === linkedAsset.assetTag);
  assert.equal(linkedRow.values.custodianId, transferTech.id); assert.equal(linkedRow.values.siteId, companySite.id); assert.equal(linkedRow.values.serviceId, csvService.id);
  const mapped = await importAssets(companyId, userId, 'it_manager', { csv: 'assetTag,type,name,site,service\nCI-MAPPED,equipment,Mapped,CSV site,CSV service', idempotencyKey: 'assets-ci-mapped' });
  assert.equal(mapped.rows[0].errors.length, 0); assert.equal(mapped.rows[0].values.siteId, companySite.id); assert.equal(mapped.rows[0].values.serviceId, csvService.id);
  const foreignReferences = await importAssets(otherCompanyId, userId, 'it_manager', { csv: 'assetTag,type,name,site,service\nCI-MAPPED-B,equipment,Mapped,CSV site,CSV service', idempotencyKey: 'assets-ci-mapped-other' });
  assert.match(foreignReferences.rows[0].errors.join(' '), /Site not found/); assert.match(foreignReferences.rows[0].errors.join(' '), /Service not found/);
  const tenDays = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10); const sixtyDays = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const serviceOwner = await addUser('technician');
  const [ownedService] = await createService(companyId, 'it_manager', { name: 'Alert owner service', description: 'Owned service', ownerId: serviceOwner.id });
  const [alertAsset] = await createAsset(companyId, 'it_manager', { assetTag: 'CI-ALERT', type: 'equipment', name: 'Alert asset', serviceId: ownedService.id, warrantyExpires: tenDays });
  await createAsset(companyId, 'it_manager', { assetTag: 'CI-FUTURE', type: 'equipment', name: 'Future asset', warrantyExpires: sixtyDays });
  const [retiredAsset] = await createAsset(companyId, 'it_manager', { assetTag: 'CI-RETIRED', type: 'equipment', name: 'Retired asset', status: 'retired', warrantyExpires: tenDays });
  await tickWithLock(); await tickWithLock();
  const alertJobs = await sql`select kind,event_key,payload from delivery_jobs where company_id=${companyId} and event_key like ${`asset-alert:${alertAsset.id}:%`}`;
  assert.equal(alertJobs.length, 1); assert.equal(alertJobs[0].kind, 'asset_alert'); assert.equal(unseal(alertJobs[0].payload).email, serviceOwner.email); assert.equal(unseal(alertJobs[0].payload).assetId, alertAsset.id);
  assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and event_key like ${`asset-alert:${retiredAsset.id}:%`}`)[0].n, 0);
  const [futureAsset] = await sql`select id from assets where company_id=${companyId} and asset_tag='CI-FUTURE'`;
  assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and event_key like ${`asset-alert:${futureAsset.id}:%`}`)[0].n, 0);
  const ticket = await createTicket(companyId, userId, 'it_manager', { type: 'incident', subject: 'Offline printer', description: 'Cannot print', impact: 2, urgency: 2 });
  const problem = await createProblem(companyId, userId, 'it_manager', { number: 'PR-CI', title: 'Printer fault', description: 'Recurring issue' });
  const link = await linkProblemTicket(companyId, userId, 'it_manager', problem.id, ticket.id);
  assert.equal(link.problemId, problem.id);
  assert.equal((await getProblem(companyId, userId, 'it_manager', problem.id)).tickets.length, 1);
  const problemRace = await Promise.allSettled([updateProblem(companyId, userId, 'it_manager', problem.id, { version: problem.version, rootCause: 'Bad printer driver' }), updateProblem(companyId, userId, 'it_manager', problem.id, { version: problem.version, workaround: 'Restart printer' })]);
  assert.equal(problemRace.length, 2);
  const fulfilledProblemUpdates = problemRace.filter((result) => result.status === 'fulfilled');
  const rejectedProblemUpdates = problemRace.filter((result) => result.status === 'rejected');
  assert.equal(fulfilledProblemUpdates.length, 1);
  assert.equal(rejectedProblemUpdates.length, 1);
  assert.ok(rejectedProblemUpdates[0].reason instanceof ConflictError);
  assert.equal((await linkProblemTicket(companyId, userId, 'it_manager', problem.id, ticket.id)).ticketId, ticket.id);
  await assert.rejects(() => linkProblemTicket(otherCompanyId, userId, 'it_manager', problem.id, ticket.id), /Problem not found/);
  const outside = await addUser('technician');
  const [group] = await sql`insert into groups(company_id,name,sensitive) values(${companyId},'Problem secret',true) returning id`;
  const insideTech = await addUser('technician');
  await sql`update memberships set group_id=${group.id} where company_id=${companyId} and user_id=${insideTech.id}`;
  await assert.rejects(() => createTicket(companyId, userId, 'it_manager', { type: 'incident', subject: 'Sensitive assignment', description: 'Must stay in group', impact: 2, urgency: 2, groupId: group.id, assigneeId: outside.id }), /sensitive group/);
  const assigned = await createTicket(companyId, userId, 'it_manager', { type: 'incident', subject: 'Sensitive assignment allowed', description: 'Group member', impact: 2, urgency: 2, groupId: group.id, assigneeId: insideTech.id });
  assert.equal(assigned.assigneeId, insideTech.id);
  const managerAssigned = await createTicket(companyId, userId, 'it_manager', { type: 'incident', subject: 'Sensitive manager assignment', description: 'Managers can work outside a group', impact: 2, urgency: 2, groupId: group.id, assigneeId: userId });
  assert.equal(managerAssigned.assigneeId, userId);
  const ordinary = await createTicket(companyId, userId, 'it_manager', { type: 'incident', subject: 'Sensitive reassignment', description: 'Keep assigned to group', impact: 2, urgency: 2, groupId: group.id });
  await assert.rejects(() => updateTicket(companyId, userId, 'it_manager', ordinary.id, { version: ordinary.version, assigneeId: outside.id }), /sensitive group/);
  const reassigned = await updateTicket(companyId, userId, 'it_manager', ordinary.id, { version: ordinary.version, assigneeId: insideTech.id }); assert.equal(reassigned.assigneeId, insideTech.id);
  await updatePerson(companyId, userId, 'it_manager', insideTech.id, { active: false, reassignTo: outside.id });
  assert.equal((await sql`select assignee_id from tickets where id=${assigned.id}`)[0].assignee_id, null);
  assert.equal((await sql`select details->>'to' as target from ticket_audit where ticket_id=${assigned.id} and action='ticket.deactivation_reassigned'`)[0].target, null);
  const hidden = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Secret child', description: 'Private issue', impact: 2, urgency: 2 });
  await sql`update tickets set group_id=${group.id} where id=${hidden.id}`;
  await linkProblemTicket(companyId, userId, 'it_manager', problem.id, hidden.id);
  const outsideView = await getProblem(companyId, outside.id, 'technician', problem.id);
  assert.equal(JSON.stringify(outsideView).includes(hidden.id), false);
  await assert.rejects(() => linkProblemTicket(companyId, outside.id, 'technician', problem.id, hidden.id), /Ticket not found/);
  const requesterTicket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Requester printer', description: 'Needs repair', impact: 2, urgency: 2 });
  await linkProblemTicket(companyId, userId, 'it_manager', problem.id, requesterTicket.id);
  const requesterView = await getProblem(companyId, requesterId, 'requester', problem.id);
  assert.equal(Object.hasOwn(requesterView.problem, 'rootCause'), false);
  const [currentProblem] = await sql`select workaround from problems where id=${problem.id}`;
  assert.equal(requesterView.problem.workaround, currentProblem.workaround);
  assert.equal((await listProblems(otherCompanyId, 'it_manager')).length, 0);
  const raceChange = await createChange(companyId, userId, 'it_manager', { number: 'CH-RACE', title: 'Concurrent update', description: 'Test concurrency', type: 'normal', risk: 2, implementationPlan: 'Install driver', testPlan: 'Print page', rollbackPlan: 'Restore driver' });
  const changeRace = await Promise.allSettled([updateChange(companyId, userId, 'it_manager', raceChange.id, { version: raceChange.version, title: 'Concurrent A' }), updateChange(companyId, userId, 'it_manager', raceChange.id, { version: raceChange.version, title: 'Concurrent B' })]);
  assert.equal(changeRace.filter((r) => r.status === 'fulfilled').length, 1); assert.ok(changeRace.some((r) => r.status === 'rejected' && r.reason instanceof ConflictError));
  const change = await createChange(companyId, userId, 'it_manager', { number: 'CH-CI', title: 'Printer fix', description: 'Replace driver', type: 'normal', risk: 2, implementationPlan: 'Install driver', testPlan: 'Print page', rollbackPlan: 'Restore driver' });
  const approver = await addUser('it_manager');
  const submitted = await updateChange(companyId, userId, 'it_manager', change.id, { version: change.version, status: 'pending_approval' });
  const approval = await approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', submitted.version);
  const updated = await updateChange(companyId, userId, 'it_manager', change.id, { version: submitted.version, implementationPlan: 'Install revised driver' });
  assert.equal(updated.status, 'pending_approval');
  assert.equal(updated.version, submitted.version + 1);
  const [stored] = await sql`select state from change_approvals where id = ${approval.id}`;
  assert.equal(stored.state, 'invalidated');
  await assert.rejects(() => approveChange(companyId, approver.id, 'it_manager', change.id, 'approved', submitted.version), /Stale/);
  assert.equal((await listChanges(otherCompanyId, userId, 'it_manager')).length, 0);
  const [article] = await createArticle(companyId, userId, 'it_manager', { title: 'Versioned article', body: 'Draft', visibility: 'it_only' });
  const articleRace = await Promise.allSettled([editArticle(companyId, userId, 'it_manager', article.id, { version: article.version, title: 'Article A', body: 'Draft A', visibility: 'it_only' }), editArticle(companyId, userId, 'it_manager', article.id, { version: article.version, title: 'Article B', body: 'Draft B', visibility: 'it_only' })]);
  assert.equal(articleRace.filter((r) => r.status === 'fulfilled').length, 1); assert.ok(articleRace.some((r) => r.status === 'rejected' && r.reason instanceof ConflictError));
});
