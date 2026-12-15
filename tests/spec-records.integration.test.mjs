import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { createSession } from '../lib/auth/service.ts';
import { createTicket, getTicket } from '../lib/tickets/service.ts';
import { createCatalogRequest, decideCatalogApproval, getCatalogRequest, listCatalogForms } from '../lib/catalog/service.ts';
import { createAsset, createService, exportAssets, getAsset } from '../lib/assets/service.ts';
import { createProblem, getProblem, updateProblem } from '../lib/problems/service.ts';
import { createChange, listChanges } from '../lib/changes/service.ts';
import { createArticle, publishArticle, submitArticleReview } from '../lib/knowledge/service.ts';
import { GET as listTicketsRoute } from '../app/api/tickets/route.ts';
import { POST as linkRoute } from '../app/api/tickets/[ticketId]/links/route.ts';
import { POST as addTaskRoute, PATCH as updateTaskRoute } from '../app/api/tickets/[ticketId]/tasks/route.ts';
import { POST as bulkRoute } from '../app/api/tickets/bulk/route.ts';
import { GET as catalogRequestRoute } from '../app/api/catalog/[requestId]/route.ts';
import { POST as catalogApprovalRoute } from '../app/api/catalog/[requestId]/approvals/route.ts';
import { PATCH as catalogFormsRoute } from '../app/api/catalog/forms/route.ts';
import { GET as listRoutingRoute, POST as routingRoute } from '../app/api/sla/routing/route.ts';
import { POST as changesRoute } from '../app/api/changes/route.ts';
import { GET as listArticlesRoute } from '../app/api/knowledge/route.ts';
import { PATCH as articleRoute } from '../app/api/knowledge/[articleId]/route.ts';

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

const call = (route, path, session, { method = 'GET', body, params } = {}) => {
  globalThis.__relayTestSession = session;
  const headers = { cookie: `relay_session=${encodeURIComponent(session)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const request = new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return params ? route(request, { params: Promise.resolve(params) }) : route(request);
};
const ticketInput = (subject, impact = 3, urgency = 3) => ({ type: 'incident', subject, description: 'Details', impact, urgency });
const laptop = (model) => ({ model, startDate: '2027-01-01', reason: 'Records coverage' });

test('ticket, catalog, routing, asset, problem, change and knowledge requirements run against PostgreSQL', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  const technician = await addUser('technician', companyId, 'Records technician');
  const managerSession = await createSession(userId);
  const technicianSession = await createSession(technician.id);
  const requesterSession = await createSession(requesterId);

  await t.test('ticket filters narrow the queue and reject invalid values', async () => {
    const urgent = await createTicket(companyId, requesterId, 'requester', ticketInput('Filter urgent', 1, 1));
    const assigned = await createTicket(companyId, requesterId, 'requester', ticketInput('Filter assigned'));
    const [group] = await sql`insert into groups (company_id, name) values (${companyId}, 'Filter queue') returning id`;
    await sql`update tickets set assignee_id=${technician.id}, group_id=${group.id} where id=${assigned.id}`;
    await sql`update tickets set assignee_id=null where id=${urgent.id}`;
    const list = async (query) => { const response = await call(listTicketsRoute, `/api/tickets?companyId=${companyId}&${query}`, managerSession); return { status: response.status, body: await response.json() }; };
    const ids = (result) => result.body.tickets.map((ticket) => ticket.id);
    assert.deepEqual(ids(await list('priority=p1')), [urgent.id]);
    assert.ok(ids(await list('assigneeId=unassigned')).includes(urgent.id));
    assert.ok(!ids(await list('assigneeId=unassigned')).includes(assigned.id));
    assert.deepEqual(ids(await list(`assigneeId=${technician.id}`)), [assigned.id]);
    assert.deepEqual(ids(await list(`groupId=${group.id}`)), [assigned.id]);
    assert.ok(ids(await list('status=open')).includes(urgent.id));
    assert.deepEqual(ids(await list('q=Filter%20urgent')), [urgent.id]);
    for (const query of ['status=bogus', 'priority=p9', 'assigneeId=not-an-id', 'pageSize=500']) assert.equal((await list(query)).status, 400, query);
    const mine = await call(listTicketsRoute, `/api/tickets?companyId=${companyId}&priority=p1`, requesterSession);
    assert.deepEqual((await mine.json()).tickets.map((ticket) => ticket.id), [urgent.id]);
  });

  await t.test('ticket links are staff-only, idempotent, never self-referencing and hide other companies', async () => {
    const first = await createTicket(companyId, requesterId, 'requester', ticketInput('Link source'));
    const second = await createTicket(companyId, requesterId, 'requester', ticketInput('Link target'));
    const foreign = await createTicket(otherCompanyId, (await addUser('requester', otherCompanyId)).id, 'requester', ticketInput('Foreign link'));
    const link = (session, linkedTicketId, relation = 'related') => call(linkRoute, `/api/tickets/${first.id}/links?companyId=${companyId}`, session, { method: 'POST', params: { ticketId: first.id }, body: { linkedTicketId, relation } });
    const created = await link(technicianSession, second.id);
    assert.equal(created.status, 201);
    const { link: row } = await created.json();
    const again = await link(technicianSession, second.id);
    assert.equal((await again.json()).link.id, row.id);
    assert.equal((await link(technicianSession, first.id)).status, 400);
    assert.equal((await link(requesterSession, second.id)).status, 403);
    assert.equal((await link(technicianSession, foreign.id)).status, 404);
    assert.equal((await sql`select count(*)::int as n from ticket_links where ticket_id=${first.id}`)[0].n, 1);
    const detail = await getTicket(companyId, requesterId, 'requester', second.id);
    assert.deepEqual(detail.links.map(({ ticketId, linkedTicketId, relation }) => ({ ticketId, linkedTicketId, relation })), [{ ticketId: first.id, linkedTicketId: second.id, relation: 'related' }]);
  });

  await t.test('ticket tasks are staff-only, idempotent and tracked to completion', async () => {
    const ticket = await createTicket(companyId, requesterId, 'requester', ticketInput('Task ticket'));
    const params = { ticketId: ticket.id };
    const path = `/api/tickets/${ticket.id}/tasks?companyId=${companyId}`;
    const created = await call(addTaskRoute, path, technicianSession, { method: 'POST', params, body: { title: 'Replace cable', assigneeId: technician.id, idempotencyKey: 'cable' } });
    assert.equal(created.status, 201);
    const { task } = await created.json();
    assert.equal((await (await call(addTaskRoute, path, technicianSession, { method: 'POST', params, body: { title: 'Replace cable', idempotencyKey: 'cable' } })).json()).task.id, task.id);
    assert.equal((await call(addTaskRoute, path, technicianSession, { method: 'POST', params, body: { title: 'Bad assignee', assigneeId: requesterId } })).status, 400);
    assert.equal((await call(addTaskRoute, path, requesterSession, { method: 'POST', params, body: { title: 'Requester task' } })).status, 403);
    assert.equal((await call(updateTaskRoute, path, requesterSession, { method: 'PATCH', params, body: { taskId: task.id, status: 'completed' } })).status, 403);
    assert.equal((await call(updateTaskRoute, path, technicianSession, { method: 'PATCH', params, body: { taskId: task.id, status: 'bogus' } })).status, 400);
    assert.equal((await call(updateTaskRoute, path, technicianSession, { method: 'PATCH', params, body: { taskId: '00000000-0000-4000-8000-000000000000', status: 'completed' } })).status, 404);
    const done = await call(updateTaskRoute, path, technicianSession, { method: 'PATCH', params, body: { taskId: task.id, status: 'completed' } });
    assert.equal(done.status, 200);
    assert.equal((await done.json()).task.status, 'completed');
    assert.deepEqual((await getTicket(companyId, userId, 'it_manager', ticket.id)).tasks.map((row) => row.status), ['completed']);
    assert.ok((await sql`select action from ticket_audit where ticket_id=${ticket.id}`).some((row) => row.action === 'ticket.task_updated'));
  });

  await t.test('bulk updates apply each visible ticket independently and are staff-only', async () => {
    const a = await createTicket(companyId, requesterId, 'requester', ticketInput('Bulk A'));
    const b = await createTicket(companyId, requesterId, 'requester', ticketInput('Bulk B'));
    const records = [{ id: a.id, version: a.version }, { id: b.id, version: b.version }];
    const response = await call(bulkRoute, `/api/tickets/bulk?companyId=${companyId}`, managerSession, { method: 'POST', body: { records, changes: { assigneeId: technician.id } } });
    assert.equal(response.status, 200);
    const { results } = await response.json();
    assert.deepEqual(results.map((row) => [row.id, row.ok]), [[a.id, true], [b.id, true]]);
    assert.deepEqual((await sql`select assignee_id from tickets where id in (${a.id}, ${b.id})`).map((row) => row.assignee_id), [technician.id, technician.id]);
    assert.equal((await call(bulkRoute, `/api/tickets/bulk?companyId=${companyId}`, requesterSession, { method: 'POST', body: { records, changes: { status: 'cancelled' } } })).status, 403);
    assert.equal((await call(bulkRoute, `/api/tickets/bulk?companyId=${companyId}`, managerSession, { method: 'POST', body: { records, changes: { subject: 'Not allowed' } } })).status, 400);
  });

  await t.test('catalog approvals can be reassigned by managers and the request history records each step', async () => {
    const request = await createCatalogRequest(companyId, requesterId, 'requester', 'software', { software: 'Editor', licenseType: 'Named', reason: 'History' });
    // Created after the request so it is not already the service-owner approver.
    const reviewer = await addUser('approver', companyId, 'Catalog approver');
    const [before] = await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='manager'`;
    const reassigned = await call(catalogApprovalRoute, `/api/catalog/${request.id}/approvals?companyId=${companyId}`, managerSession, { method: 'POST', params: { requestId: request.id }, body: { action: 'reassign', stage: 'manager', approverId: reviewer.id } });
    assert.equal(reassigned.status, 200, await reassigned.clone().text());
    assert.notEqual(before.approver_id, reviewer.id);
    assert.equal((await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='manager'`)[0].approver_id, reviewer.id);
    assert.equal((await sql`select count(*)::int as n from delivery_jobs where company_id=${companyId} and kind='approval' and event_key like ${`approval:${request.id}:manager:%:${reviewer.id}`}`)[0].n, 1);
    const [{ revision }] = await sql`select revision from catalog_requests where id=${request.id}`;
    await decideCatalogApproval(companyId, reviewer.id, 'approver', request.id, 'manager', 'approved', revision, 'Looks fine');

    const staffView = await getCatalogRequest(companyId, userId, 'it_manager', request.id);
    assert.deepEqual(staffView.history.map((row) => row.action), ['catalog.request_created', 'catalog.approval_reassigned', 'catalog.manager_approved']);
    assert.equal(staffView.history[2].details.comment, 'Looks fine');
    const requesterView = await call(catalogRequestRoute, `/api/catalog/${request.id}?companyId=${companyId}`, requesterSession, { params: { requestId: request.id } });
    assert.equal(requesterView.status, 200);
    const { history } = await requesterView.json();
    assert.deepEqual(history.map((row) => row.action), ['catalog.request_created', 'catalog.approval_reassigned', 'catalog.manager_approved']);
    assert.ok(history.every((row) => Object.keys(row).sort().join(',') === 'action,actorName,createdAt,id'), 'requesters see history actor display names without approval details');
  });

  await t.test('managers configure a form service owner who then receives the second approval', async () => {
    const owner = await addUser('approver', companyId, 'Laptop service owner');
    const form = (await listCatalogForms(companyId)).find((item) => item.itemType === 'laptop');
    const configured = await call(catalogFormsRoute, `/api/catalog/forms?companyId=${companyId}`, managerSession, { method: 'PATCH', body: { formId: form.id, ownerId: owner.id } });
    assert.equal(configured.status, 200, await configured.clone().text());
    assert.equal((await configured.json()).form.serviceOwnerId, owner.id);
    assert.equal((await call(catalogFormsRoute, `/api/catalog/forms?companyId=${companyId}`, managerSession, { method: 'PATCH', body: { formId: form.id, ownerId: requesterId } })).status, 400);
    const request = await createCatalogRequest(companyId, requesterId, 'requester', 'laptop', laptop('Owner routed'));
    assert.equal((await sql`select approver_id from catalog_approvals where request_id=${request.id} and stage='service_owner'`)[0].approver_id, owner.id);
  });

  await t.test('managers create routing rules that assign matching new tickets', async () => {
    const target = await addUser('technician', companyId, 'Routing target');
    const foreignStaff = await addUser('technician', otherCompanyId);
    const inactiveMember = await addUser('technician');
    const inactiveUser = await addUser('technician');
    await sql`update memberships set active = false where company_id = ${companyId} and user_id = ${inactiveMember.id}`;
    await sql`update users set active = false where id = ${inactiveUser.id}`;
    const [foreignGroup] = await sql`insert into groups (company_id, name) values (${otherCompanyId}, 'Other service desk') returning id`;
    const [localGroup] = await sql`insert into groups (company_id, name) values (${companyId}, 'Local service desk') returning id`;
    const denied = await call(routingRoute, `/api/sla/routing?companyId=${companyId}`, technicianSession, { method: 'POST', body: { name: 'Technician rule', priority: 'p2', targetAssigneeId: target.id } });
    assert.equal(denied.status, 403);
    assert.equal((await call(routingRoute, `/api/sla/routing?companyId=${companyId}`, managerSession, { method: 'POST', body: { name: '' } })).status, 400);
    const assigneeError = 'Routing assignee must be active IT staff in this company';
    for (const [body, error] of [
      [{ targetAssigneeId: foreignStaff.id }, assigneeError],
      [{ targetAssigneeId: inactiveMember.id }, assigneeError],
      [{ targetAssigneeId: inactiveUser.id }, assigneeError],
      [{ targetAssigneeId: requesterId }, assigneeError],
      [{ targetGroupId: foreignGroup.id, targetAssigneeId: target.id }, 'Routing group must belong to this company'],
    ]) {
      const rejected = await call(routingRoute, `/api/sla/routing?companyId=${companyId}`, managerSession, { method: 'POST', body: { ...body, name: 'Rejected rule' } });
      assert.equal(rejected.status, 400);
      assert.deepEqual(await rejected.json(), { error });
    }
    assert.equal((await sql`select id from routing_rules where company_id = ${companyId} and name = 'Rejected rule'`).length, 0);
    const created = await call(routingRoute, `/api/sla/routing?companyId=${companyId}`, managerSession, { method: 'POST', body: { name: 'High priority to target', priority: 'p2', targetAssigneeId: target.id, targetGroupId: localGroup.id, sortOrder: 1 } });
    assert.equal(created.status, 201);
    const listed = await call(listRoutingRoute, `/api/sla/routing?companyId=${companyId}`, technicianSession);
    assert.ok((await listed.json()).rules.some((rule) => rule.name === 'High priority to target'));
    const routed = await createTicket(companyId, requesterId, 'requester', ticketInput('Routed ticket', 1, 2));
    assert.equal(routed.priority, 'p2');
    assert.equal(routed.assigneeId, target.id);
    const notRouted = await createTicket(companyId, requesterId, 'requester', ticketInput('Not routed', 3, 3));
    assert.notEqual(notRouted.assigneeId, target.id);
  });

  await t.test('licenses keep renewal dates through detail and export', async () => {
    const [license] = await createAsset(companyId, 'it_manager', { assetTag: 'LIC-001', type: 'license', name: 'Design suite seat', renewalDate: '2027-06-30' });
    assert.equal(license.type, 'license');
    const { asset } = await getAsset(companyId, userId, 'it_manager', license.id);
    assert.equal(String(asset.renewalDate).slice(0, 10), '2027-06-30');
    const csv = await exportAssets(companyId, 'it_manager');
    assert.match(csv, /"LIC-001","license","Design suite seat".*"2027-06-30"/);
    await assert.rejects(() => createAsset(companyId, 'requester', { assetTag: 'LIC-002', type: 'license', name: 'Denied' }));
  });

  await t.test('problems record known errors and require a resolution before resolving', async () => {
    const problem = await createProblem(companyId, userId, 'it_manager', { number: 'PR-LIFECYCLE', title: 'Printer outages', description: 'Repeated outages', ownerId: technician.id });
    assert.equal(problem.ownerId, technician.id);
    const open = await updateProblem(companyId, userId, 'it_manager', problem.id, { version: problem.version, status: 'open', rootCause: 'Driver bug' });
    const known = await updateProblem(companyId, userId, 'it_manager', problem.id, { version: open.version, status: 'known_error', knownError: 'Driver 4.2 crashes', workaround: 'Restart spooler' });
    assert.deepEqual({ status: known.status, knownError: known.knownError, workaround: known.workaround }, { status: 'known_error', knownError: 'Driver 4.2 crashes', workaround: 'Restart spooler' });
    await assert.rejects(() => updateProblem(companyId, userId, 'it_manager', problem.id, { version: known.version, status: 'resolved' }), /Resolution is required/);
    const resolved = await updateProblem(companyId, userId, 'it_manager', problem.id, { version: known.version, status: 'resolved', resolution: 'Driver 4.3 deployed' });
    assert.deepEqual({ status: resolved.status, resolution: resolved.resolution }, { status: 'resolved', resolution: 'Driver 4.3 deployed' });
    const { history } = await getProblem(companyId, userId, 'it_manager', problem.id);
    assert.deepEqual(history.map((row) => row.action), ['problem.created', 'problem.updated', 'problem.updated', 'problem.updated']);
    assert.equal(history[2].details.knownError, 'Driver 4.2 crashes');
  });

  await t.test('change templates seed plans, and changes keep schedules and same-company services and assets', async () => {
    const template = await call(changesRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: { kind: 'template', name: 'Patch window', type: 'standard', risk: 1, implementationPlan: 'Apply patch', testPlan: 'Smoke test', rollbackPlan: 'Uninstall patch' } });
    assert.equal(template.status, 201, await template.clone().text());
    const { template: row } = await template.json();
    const [service] = await createService(companyId, 'it_manager', { name: 'Email', description: 'Mail service' });
    const [asset] = await createAsset(companyId, 'it_manager', { assetTag: 'CHG-001', type: 'equipment', name: 'Mail server' });
    const created = await call(changesRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: { number: 'CH-TEMPLATE', title: 'Monthly patch', description: 'From template', templateId: row.id, scheduledStart: '2027-02-01T22:00:00.000Z', scheduledEnd: '2027-02-01T23:00:00.000Z', services: [service.id], assets: [asset.id] } });
    assert.equal(created.status, 201, await created.clone().text());
    const { change } = await created.json();
    assert.deepEqual({ type: change.type, risk: change.risk, implementationPlan: change.implementationPlan, testPlan: change.testPlan, rollbackPlan: change.rollbackPlan, templateId: change.templateId }, { type: 'standard', risk: 1, implementationPlan: 'Apply patch', testPlan: 'Smoke test', rollbackPlan: 'Uninstall patch', templateId: row.id });
    assert.equal(new Date(change.scheduledStart).toISOString(), '2027-02-01T22:00:00.000Z');
    assert.equal(new Date(change.scheduledEnd).toISOString(), '2027-02-01T23:00:00.000Z');
    const listed = (await listChanges(companyId, userId, 'it_manager')).find((item) => item.id === change.id);
    assert.deepEqual(listed.services.map((item) => item.id), [service.id]);
    assert.deepEqual(listed.assets.map((item) => item.id), [asset.id]);

    const [foreignService] = await createService(otherCompanyId, 'it_manager', { name: 'Foreign', description: 'Other company' });
    await assert.rejects(() => createChange(companyId, userId, 'it_manager', { number: 'CH-FOREIGN-SVC', title: 'Foreign', description: 'Foreign', templateId: row.id, services: [foreignService.id] }), /outside this company/);
    const foreignTemplate = await call(changesRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: { number: 'CH-NO-TEMPLATE', title: 'Missing', description: 'Missing', templateId: '00000000-0000-4000-8000-000000000000' } });
    assert.equal(foreignTemplate.status, 404);
    assert.equal((await sql`select count(*)::int as n from changes where company_id=${companyId} and number in ('CH-FOREIGN-SVC','CH-NO-TEMPLATE')`)[0].n, 0);
    assert.equal((await call(changesRoute, `/api/changes?companyId=${companyId}`, requesterSession, { method: 'POST', body: { kind: 'template', name: 'Denied', type: 'standard', risk: 1, implementationPlan: 'a', testPlan: 'b', rollbackPlan: 'c' } })).status, 403);
  });

  await t.test('knowledge articles keep review due dates and start as drafts', async () => {
    const [article] = await createArticle(companyId, technician.id, 'technician', { title: 'VPN setup', body: 'Steps', visibility: 'employee', status: 'published', reviewDueAt: '2027-03-01T00:00:00.000Z' });
    assert.equal(article.status, 'draft');
    assert.equal(new Date(article.reviewDueAt).toISOString(), '2027-03-01T00:00:00.000Z');
    await assert.rejects(() => createArticle(companyId, requesterId, 'requester', { title: 'Denied', body: 'Denied', visibility: 'employee' }), /Only IT staff may manage articles/);
  });

  await t.test('knowledge articles can be archived by IT staff and archived articles are hidden from requesters', async () => {
    const otherManager = await addUser('it_manager', otherCompanyId, 'Other company knowledge manager');
    const otherManagerSession = await createSession(otherManager.id);
    const [published] = await createArticle(companyId, technician.id, 'technician', { title: 'Printer reset guide', body: 'Hold the reset button', visibility: 'employee' });
    await submitArticleReview(companyId, technician.id, 'technician', published.id, userId);
    await publishArticle(companyId, userId, 'it_manager', published.id);
    const [draft] = await createArticle(companyId, technician.id, 'technician', { title: 'Draft to retire', body: 'Old notes', visibility: 'employee' });
    const archive = (session, id, scope = companyId) => call(articleRoute, `/api/knowledge/${id}?companyId=${scope}`, session, { method: 'PATCH', params: { articleId: id }, body: { action: 'archive' } });
    const listed = async (session, query = '') => (await (await call(listArticlesRoute, `/api/knowledge?companyId=${companyId}${query}`, session)).json()).articles.map((article) => article.id);
    const statusOf = async (id) => (await sql`select status from knowledge_articles where id=${id}`)[0].status;
    assert.ok((await listed(requesterSession)).includes(published.id), 'requesters see the published article before archive');

    const requesterAttempt = await archive(requesterSession, published.id);
    assert.equal(requesterAttempt.status, 403);
    assert.equal((await requesterAttempt.json()).error, 'Only IT staff may archive articles');
    const foreignAttempt = await archive(otherManagerSession, published.id, otherCompanyId);
    assert.equal(foreignAttempt.status, 404);
    assert.equal(await statusOf(published.id), 'published');

    const archived = await archive(technicianSession, published.id);
    assert.equal(archived.status, 200, await archived.clone().text());
    assert.equal((await archived.json()).article.status, 'archived');
    const archivedDraft = await archive(managerSession, draft.id);
    assert.equal(archivedDraft.status, 200);
    assert.equal(await statusOf(draft.id), 'archived');
    assert.equal((await archive(technicianSession, published.id)).status, 409);

    assert.ok(!(await listed(requesterSession)).includes(published.id), 'archived articles are hidden from requesters');
    assert.ok(!(await listed(requesterSession, '&status=archived')).includes(published.id), 'requesters cannot ask for archived articles');
    assert.ok(!(await listed(technicianSession)).includes(published.id), 'archived articles leave the default staff listing');
    assert.deepEqual((await listed(technicianSession, '&status=archived')).filter((id) => [published.id, draft.id].includes(id)).sort(), [published.id, draft.id].sort());
  });
});
