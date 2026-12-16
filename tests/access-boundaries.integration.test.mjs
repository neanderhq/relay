import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { createSession, getSession } from '../lib/auth/service.ts';
import { hashPassword } from '../lib/auth/crypto.ts';
import { addCatalogTask, createCatalogRequest, decideCatalogApproval } from '../lib/catalog/service.ts';
import { createTicket } from '../lib/tickets/service.ts';
import { ingestInbound } from '../lib/mail/service.ts';
import { applyImport } from '../lib/people/workflows.ts';
import { backupCompany } from '../lib/recovery/service.ts';
import { ForbiddenError, NotFoundError } from '../lib/validation.ts';
import { GET as catalogRequestRoute, PATCH as patchCatalogRequestRoute } from '../app/api/catalog/[requestId]/route.ts';
import { POST as catalogApprovalRoute } from '../app/api/catalog/[requestId]/approvals/route.ts';
import { POST as addCatalogTaskRoute, PATCH as catalogTaskRoute } from '../app/api/catalog/[requestId]/tasks/route.ts';
import { PATCH as catalogFormsRoute } from '../app/api/catalog/forms/route.ts';
import { POST as signInRoute } from '../app/api/auth/sign-in/route.ts';
import { GET as listTicketsRoute, POST as ticketsRoute } from '../app/api/tickets/route.ts';
import { POST as ticketTaskRoute } from '../app/api/tickets/[ticketId]/tasks/route.ts';
import { POST as archiveRoute } from '../app/api/tickets/[ticketId]/archive/route.ts';
import { POST as problemsRoute } from '../app/api/problems/route.ts';
import { POST as peopleRoute } from '../app/api/people/route.ts';
import { POST as backupRoute } from '../app/api/recovery/backup/route.ts';
import { POST as restoreRoute } from '../app/api/recovery/restore/route.ts';
import { GET as ownerRoute } from '../app/api/recovery/owner/route.ts';
import { GET as reportsRoute } from '../app/api/reports/route.ts';
import { GET as reportExportRoute } from '../app/api/reports/export/route.ts';
import { GET as auditExportRoute } from '../app/api/reports/export/audit/route.ts';
import { GET as approvalReportRoute } from '../app/api/reports/approvals/route.ts';
import { GET as satisfactionReportRoute } from '../app/api/reports/satisfaction/route.ts';

process.env.RELAY_BACKUP_SIGNING_KEY ??= 'isolated-integration-test-backup-signing-key';

// Routes that read cookies through next/headers get the session from globalThis.__relayTestSession.
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'next/headers' ? 'next/headers.js' : specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('/next/headers.js')) return { format: 'module', source: 'export async function cookies() { return { get: () => ({ value: globalThis.__relayTestSession }) }; }', shortCircuit: true };
    return nextLoad(url, context);
  },
});

const laptop = (model) => ({ model, startDate: '2027-01-01', reason: 'Access boundary fixture' });
const call = (route, path, session, { method = 'GET', body, params } = {}) => {
  globalThis.__relayTestSession = session;
  const headers = { cookie: `relay_session=${encodeURIComponent(session)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const request = new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return params ? route(request, { params: Promise.resolve(params) }) : route(request);
};

test('inactive companies deny session access and sign-in preserves active memberships', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  const shared = await addUser('admin');
  const localOnly = await addUser('admin');
  const password = 'Fictional company password 123!';
  const passwordHash = await hashPassword(password);
  await sql`update users set password_hash=${passwordHash} where id in (${shared.id}, ${localOnly.id})`;
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${shared.id}, 'requester')`;
  const sharedToken = await createSession(shared.id);
  const localToken = await createSession(localOnly.id);
  const ticketsPath = `/api/tickets?companyId=${companyId}`;
  assert.equal((await call(listTicketsRoute, ticketsPath, sharedToken)).status, 200);

  await sql`update companies set active=false where id=${companyId}`;

  assert.equal((await call(listTicketsRoute, ticketsPath, sharedToken)).status, 401);
  const ticket = { type: 'incident', subject: 'Inactive company ticket', description: 'Fictional ticket', impact: 3, urgency: 3 };
  const write = await call(ticketsRoute, ticketsPath, sharedToken, { method: 'POST', body: ticket });
  assert.equal(write.status, 401);
  const [{ count }] = await sql`select count(*)::int as count from tickets where company_id=${companyId}`;
  assert.equal(count, 0);
  const backup = await call(backupRoute, `/api/recovery/backup?companyId=${companyId}`, sharedToken, { method: 'POST' });
  assert.equal(backup.status, 403);
  assert.equal(backup.headers.get('content-disposition'), null);
  assert.equal(await getSession(localToken), null);
  assert.equal((await getSession(sharedToken))?.publicUser.companyId, otherCompanyId);
  assert.equal((await call(listTicketsRoute, `/api/tickets?companyId=${otherCompanyId}`, sharedToken)).status, 200);

  const signIn = (email) => signInRoute(new Request('http://localhost/api/auth/sign-in', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  }));
  const denied = await signIn(localOnly.email);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('set-cookie'), null);
  const allowed = await signIn(shared.email);
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get('set-cookie') ?? '', /^relay_session=/);
  const { user } = await allowed.json();
  assert.equal(user.companyId, otherCompanyId);
  assert.equal(user.role, 'requester');
});

test('access boundaries hide records with 404 and reject forbidden actions with 403', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  await addUser('technician');

  await t.test('a requester gets 404 for another requester\'s catalog request and other hidden records', async () => {
  const otherRequester = await addUser('requester', companyId, 'Second requester');
  const otherRequesterSession = await createSession(otherRequester.id);
  const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', laptop('Private laptop model'));
  const params = { requestId: request.id };
  const before = (await sql`select status, revision, form_data, cancellation_reason from catalog_requests where id=${request.id}`)[0];

  const opened = await call(catalogRequestRoute, `/api/catalog/${request.id}?companyId=${companyId}`, otherRequesterSession, { params });
  assert.equal(opened.status, 404);
  const openedText = await opened.text();
  assert.equal(JSON.parse(openedText).error, 'Catalog request not found');
  assert.doesNotMatch(openedText, /Private laptop model/);

  const cancelled = await call(patchCatalogRequestRoute, `/api/catalog/${request.id}?companyId=${companyId}`, otherRequesterSession, { method: 'PATCH', params, body: { action: 'cancel', reason: 'Not mine' } });
  assert.equal(cancelled.status, 404);
  const edited = await call(patchCatalogRequestRoute, `/api/catalog/${request.id}?companyId=${companyId}`, otherRequesterSession, { method: 'PATCH', params, body: { formData: laptop('Hijacked'), revision: request.revision } });
  assert.equal(edited.status, 404);
  assert.deepEqual((await sql`select status, revision, form_data, cancellation_reason from catalog_requests where id=${request.id}`)[0], before);

  // A missing approval step is a hidden record, not a validation failure.
  const [{ approver_id: managerApproverId }] = await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='manager'`;
  await sql`delete from catalog_approvals where request_id=${request.id} and stage='manager'`;
  await assert.rejects(() => decideCatalogApproval(companyId, managerApproverId, 'it_manager', request.id, 'manager', 'approved', request.revision), NotFoundError);

  // A technician outside a sensitive queue cannot discover that queue.
  const [sensitiveGroup] = await sql`insert into groups (company_id, name, sensitive) values (${companyId}, 'Sensitive queue', true) returning id`;
  const technician = await addUser('technician');
  const technicianSession = await createSession(technician.id);
  const queued = await call(ticketsRoute, `/api/tickets?companyId=${companyId}`, technicianSession, { method: 'POST', body: { type: 'incident', subject: 'Queue probe', description: 'Probe', impact: 3, urgency: 3, groupId: sensitiveGroup.id } });
  assert.equal(queued.status, 404);
  assert.equal((await queued.json()).error, 'Group not found');

  // Inbound mail that names another company's ticket is treated as not found.
  const foreignTicket = await createTicket(otherCompanyId, (await addUser('requester', otherCompanyId)).id, 'requester', { type: 'incident', subject: 'Other company ticket', description: 'Hidden', impact: 3, urgency: 3 });
  const [{ email: requesterEmail }] = await sql`select email from users where id=${requesterId}`;
  await assert.rejects(() => ingestInbound(companyId, { messageId: `<hidden-${foreignTicket.id}@mail>`, sender: requesterEmail, subject: `Re: [ticket:${foreignTicket.id}] probe`, body: 'Reply' }), NotFoundError);

  // Applying an import batch that belongs to another company is not found.
  const otherCompanyImporter = await addUser('it_manager', otherCompanyId, 'Company B importer');
  const [foreignBatch] = await sql`insert into employee_imports (company_id, actor_user_id, idempotency_key, sha256, rows) values (${otherCompanyId}, ${otherCompanyImporter.id}, 'foreign-batch', 'sha', '[]'::jsonb) returning id`;
  await assert.rejects(() => applyImport(companyId, userId, 'it_manager', foreignBatch.id), NotFoundError);
  const managerSession = await createSession(userId);
  const applied = await call(peopleRoute, `/api/people?companyId=${companyId}`, managerSession, { method: 'POST', body: { type: 'apply_import', batchId: foreignBatch.id } });
  assert.equal(applied.status, 404);
  });

  await t.test('IT-staff-only and manager-only actions return 403', async () => {
  const technician = await addUser('technician');
  const technicianSession = await createSession(technician.id);
  const requesterSession = await createSession(requesterId);
  const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', laptop('Approval fixture'));
  const before = (await sql`select approver_id, decision from catalog_approvals where request_id=${request.id} order by stage`).map((row) => ({ ...row }));

  // Technicians are IT staff, so every "Only IT staff" check admits them; these actions are reserved for admins and IT managers.
  const repair = await call(catalogApprovalRoute, `/api/catalog/${request.id}/approvals?companyId=${companyId}`, technicianSession, { method: 'POST', params: { requestId: request.id }, body: { action: 'repair_inactive' } });
  assert.equal(repair.status, 403);
  assert.equal((await repair.json()).error, 'Only managers may repair inactive approvals');
  const reassign = await call(catalogApprovalRoute, `/api/catalog/${request.id}/approvals?companyId=${companyId}`, technicianSession, { method: 'POST', params: { requestId: request.id }, body: { action: 'reassign', stage: 'manager', approverId: technician.id } });
  assert.equal(reassign.status, 403);
  const [form] = await sql`select id from catalog_forms where company_id=${companyId} and item_type='laptop'`;
  const owner = await call(catalogFormsRoute, `/api/catalog/forms?companyId=${companyId}`, technicianSession, { method: 'PATCH', body: { formId: form.id, ownerId: technician.id } });
  assert.equal(owner.status, 403);
  const ticket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: 'Archive guard', description: 'Details', impact: 3, urgency: 3 });
  const archived = await call(archiveRoute, `/api/tickets/${ticket.id}/archive?companyId=${companyId}`, technicianSession, { method: 'POST', params: { ticketId: ticket.id }, body: { reason: 'Technician attempt' } });
  assert.equal(archived.status, 403);
  assert.deepEqual((await sql`select approver_id, decision from catalog_approvals where request_id=${request.id} order by stage`).map((row) => ({ ...row })), before);
  assert.equal((await sql`select count(*)::int as n from archived_tickets where ticket_id=${ticket.id}`)[0].n, 0);

  // Literal "Only IT staff may ..." and "Only staff may ..." checks reject requesters with 403.
  const problem = await call(problemsRoute, `/api/problems?companyId=${companyId}`, requesterSession, { method: 'POST', body: { number: 'PR-403', title: 'Requester problem', description: 'Not allowed' } });
  assert.equal(problem.status, 403);
  assert.equal((await problem.json()).error, 'Only IT staff may manage problems');
  const task = await call(ticketTaskRoute, `/api/tickets/${ticket.id}/tasks?companyId=${companyId}`, requesterSession, { method: 'POST', params: { ticketId: ticket.id }, body: { title: 'Requester task' } });
  assert.equal(task.status, 403);
  const catalogTask = await call(catalogTaskRoute, `/api/catalog/${request.id}/tasks?companyId=${companyId}`, requesterSession, { method: 'PATCH', params: { requestId: request.id }, body: { taskId: request.id, status: 'completed' } });
  assert.equal(catalogTask.status, 403);
  await assert.rejects(() => addCatalogTask(companyId, requesterId, 'requester', request.id, 'Requester task'), ForbiddenError);
  });

  await t.test('company B cannot change company A catalog tasks or read company A recovery and report data', async () => {
  const companyAAdmin = await addUser('admin', companyId, 'Company A admin');
  const otherAdmin = await addUser('admin', otherCompanyId, 'Company B admin');
  const otherManager = await addUser('it_manager', otherCompanyId, 'Company B manager');
  const otherAdminSession = await createSession(otherAdmin.id);
  const otherManagerSession = await createSession(otherManager.id);
  const marker = `Company A secret ${companyId}`;
  await sql`update companies set name=${marker}, owner_email='owner-a@example.test' where id=${companyId}`;
  const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', laptop(marker));
  await sql`update catalog_requests set status='approved' where id=${request.id}`;
  const task = await addCatalogTask(companyId, userId, 'it_manager', request.id, `Prepare ${marker}`);
  const ticket = await createTicket(companyId, requesterId, 'requester', { type: 'incident', subject: marker, description: marker, impact: 3, urgency: 3 });
  await sql`insert into ticket_satisfaction (company_id, ticket_id, respondent_id, rating, comment) values (${companyId}, ${ticket.id}, ${requesterId}, 5, ${marker})`;
  const companyAData = [companyId, request.id, task.id, ticket.id, requesterId, userId, marker, 'owner-a@example.test'];
  const assertNoCompanyAData = (text, label) => { for (const value of companyAData) assert.ok(!text.includes(value), `${label} leaked ${value}`); };
  const readTask = async () => (await sql`select status, started_at, completed_at, updated_at, title, assignee_id from catalog_tasks where id=${task.id}`).map((row) => ({ ...row }));
  const readRequest = async () => (await sql`select status, revision, updated_at from catalog_requests where id=${request.id}`).map((row) => ({ ...row }));
  const taskBefore = await readTask();
  const requestBefore = await readRequest();
  const taskCount = async () => (await sql`select count(*)::int as n from catalog_tasks where request_id=${request.id}`)[0].n;

  // Company B's own session scope with company A ids: hidden as not found and nothing changes.
  const params = { requestId: request.id };
  for (const status of ['in_progress', 'completed', 'cancelled']) {
    const response = await call(catalogTaskRoute, `/api/catalog/${request.id}/tasks?companyId=${otherCompanyId}`, otherManagerSession, { method: 'PATCH', params, body: { taskId: task.id, status } });
    assert.equal(response.status, 404);
    assertNoCompanyAData(await response.text(), `catalog task ${status}`);
  }
  const added = await call(addCatalogTaskRoute, `/api/catalog/${request.id}/tasks?companyId=${otherCompanyId}`, otherManagerSession, { method: 'POST', params, body: { title: 'Foreign task' } });
  assert.equal(added.status, 404);
  // Naming company A in the URL with a company B cookie is not a company A session.
  const scopedToA = await call(catalogTaskRoute, `/api/catalog/${request.id}/tasks?companyId=${companyId}`, otherManagerSession, { method: 'PATCH', params, body: { taskId: task.id, status: 'completed' } });
  assert.equal(scopedToA.status, 401);
  assertNoCompanyAData(await scopedToA.text(), 'catalog task with company A scope');
  assert.deepEqual(await readTask(), taskBefore);
  assert.deepEqual(await readRequest(), requestBefore);
  assert.equal(await taskCount(), 1);

  // Recovery and report endpoints with company A params and a company B cookie.
  const backupA = await backupCompany(companyId, companyAAdmin.id, 'admin');
  const auditCountBefore = (await sql`select count(*)::int as n from people_audit where company_id=${companyId}`)[0].n;
  const companyCountBefore = (await sql`select count(*)::int as n from companies`)[0].n;
  const denied = [
    ['backup', backupRoute, 'POST', `/api/recovery/backup?companyId=${companyId}`, undefined],
    ['restore', restoreRoute, 'POST', `/api/recovery/restore?companyId=${companyId}`, backupA],
    ['owner', ownerRoute, 'GET', `/api/recovery/owner?companyId=${companyId}`, undefined],
    ['reports', reportsRoute, 'GET', `/api/reports?companyId=${companyId}`, undefined],
    ['ticket export', reportExportRoute, 'GET', `/api/reports/export?companyId=${companyId}`, undefined],
    ['audit export', auditExportRoute, 'GET', `/api/reports/export/audit?companyId=${companyId}`, undefined],
    ['approval report', approvalReportRoute, 'GET', `/api/reports/approvals?companyId=${companyId}`, undefined],
    ['satisfaction report', satisfactionReportRoute, 'GET', `/api/reports/satisfaction?companyId=${companyId}`, undefined],
  ];
  for (const [label, route, method, path, body] of denied) {
    const response = await call(route, path, otherAdminSession, { method, body });
    assert.equal(response.status, 403, `${label} must deny a company B session for company A`);
    assertNoCompanyAData(await response.text(), label);
  }
  // A company A backup cannot be restored into company B either.
  const crossRestore = await call(restoreRoute, `/api/recovery/restore?companyId=${otherCompanyId}`, otherAdminSession, { method: 'POST', body: backupA });
  assert.equal(crossRestore.status, 403);
  assertNoCompanyAData(await crossRestore.text(), 'cross-company restore');
  assert.equal((await sql`select count(*)::int as n from people_audit where company_id=${companyId}`)[0].n, auditCountBefore);
  assert.equal((await sql`select count(*)::int as n from companies`)[0].n, companyCountBefore);

  // Company B's own recovery and report data contain nothing from company A.
  const own = [
    ['own backup', backupRoute, 'POST', `/api/recovery/backup?companyId=${otherCompanyId}`],
    ['own reports', reportsRoute, 'GET', `/api/reports?companyId=${otherCompanyId}`],
    ['own ticket export', reportExportRoute, 'GET', `/api/reports/export?companyId=${otherCompanyId}`],
    ['own audit export', auditExportRoute, 'GET', `/api/reports/export/audit?companyId=${otherCompanyId}`],
    ['own approval report', approvalReportRoute, 'GET', `/api/reports/approvals?companyId=${otherCompanyId}`],
    ['own satisfaction report', satisfactionReportRoute, 'GET', `/api/reports/satisfaction?companyId=${otherCompanyId}`],
  ];
  for (const [label, route, method, path] of own) {
    const response = await call(route, path, otherAdminSession, { method });
    assert.equal(response.status, 200, `${label}: ${await response.clone().text()}`);
    assertNoCompanyAData(await response.text(), label);
  }
  });
});
