import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { createSession } from '../lib/auth/service.ts';
import { createArticle } from '../lib/knowledge/service.ts';
import { createChange } from '../lib/changes/service.ts';
import { createProblem } from '../lib/problems/service.ts';
import { ValidationError } from '../lib/validation.ts';
import { GET as getDirectory } from '../app/api/people/directory/route.ts';
import { POST as createChangeRoute } from '../app/api/changes/route.ts';
import { PATCH as patchChangeRoute } from '../app/api/changes/[changeId]/route.ts';
import { PATCH as patchArticleRoute } from '../app/api/knowledge/[articleId]/route.ts';
import { POST as createProblemRoute } from '../app/api/problems/route.ts';
import { PATCH as patchProblemRoute } from '../app/api/problems/[problemId]/route.ts';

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
const changeInput = (number, ownerId) => ({ number, title: 'Owner check', description: 'Owner must be staff', type: 'normal', risk: 2, implementationPlan: 'Do it', testPlan: 'Check it', rollbackPlan: 'Undo it', ownerId });

test('people directory exposes only id, name and role, and IT record owners and reviewers must be staff', async (t) => {
  const { sql, companyId, otherCompanyId, userId, requesterId, addUser } = await fixture(t);
  const technician = await addUser('technician', companyId, 'Directory technician');
  const technicianSession = await createSession(technician.id);
  const reviewerTechnician = await addUser('technician', companyId, 'Reviewer technician');
  const approver = await addUser('approver', companyId, 'Directory approver');
  const inactiveMember = await addUser('technician', companyId, 'Inactive member');
  await sql`update memberships set active = false where company_id = ${companyId} and user_id = ${inactiveMember.id}`;
  const otherCompanyTechnician = await addUser('technician', otherCompanyId, 'Other company technician');

  await t.test('a technician gets only id, name and role for active company members', async () => {
    const response = await call(getDirectory, `/api/people/directory?companyId=${companyId}`, technicianSession);
    assert.equal(response.status, 200);
    const { people } = await response.json();
    assert.ok(people.length >= 4);
    for (const person of people) assert.deepEqual(Object.keys(person).sort(), ['id', 'name', 'role']);
    assert.deepEqual(people.find((person) => person.id === technician.id), { id: technician.id, name: 'Directory technician', role: 'technician' });
    assert.equal(people.find((person) => person.id === requesterId)?.role, 'requester');
    assert.ok(!people.some((person) => person.id === inactiveMember.id));
    assert.ok(!people.some((person) => person.id === otherCompanyTechnician.id));
    assert.ok(!JSON.stringify(people).includes('@example.test'), 'directory must not expose email addresses');

    const unauthorized = await getDirectory(new Request(`http://localhost/api/people/directory?companyId=${companyId}`));
    assert.equal(unauthorized.status, 401);
  });

  await t.test('creating or reassigning a change with a non-staff owner is rejected with 400', async () => {
    const response = await call(createChangeRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: changeInput('CH-OWNER-REQ', requesterId) });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'Change owner must be an IT staff member');
    const approverOwner = await call(createChangeRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: changeInput('CH-OWNER-APPROVER', approver.id) });
    assert.equal(approverOwner.status, 400);
    const foreignOwner = await call(createChangeRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: changeInput('CH-OWNER-FOREIGN', otherCompanyTechnician.id) });
    assert.equal(foreignOwner.status, 400);
    assert.equal((await sql`select count(*)::int as n from changes where company_id=${companyId} and number like 'CH-OWNER-%'`)[0].n, 0);

    const staffOwner = await call(createChangeRoute, `/api/changes?companyId=${companyId}`, technicianSession, { method: 'POST', body: changeInput('CH-OWNER-STAFF', reviewerTechnician.id) });
    assert.equal(staffOwner.status, 201, await staffOwner.clone().text());
    const { change } = await staffOwner.json();
    assert.equal(change.ownerId, reviewerTechnician.id);
    const reassigned = await call(patchChangeRoute, `/api/changes/${change.id}?companyId=${companyId}`, technicianSession, { method: 'PATCH', params: { changeId: change.id }, body: { version: change.version, ownerId: requesterId } });
    assert.equal(reassigned.status, 400);
    assert.equal((await sql`select owner_id from changes where id=${change.id}`)[0].owner_id, reviewerTechnician.id);
    await assert.rejects(() => createChange(companyId, userId, 'it_manager', changeInput('CH-OWNER-SERVICE', requesterId)), ValidationError);
  });

  await t.test('requesting knowledge review from a non-staff reviewer is rejected with 400', async () => {
    const [article] = await createArticle(companyId, technician.id, 'technician', { title: 'Reviewer check', body: 'Body', visibility: 'employee' });
    for (const reviewerId of [requesterId, approver.id, otherCompanyTechnician.id]) {
      const response = await call(patchArticleRoute, `/api/knowledge/${article.id}?companyId=${companyId}`, technicianSession, { method: 'PATCH', params: { articleId: article.id }, body: { action: 'review', reviewerId } });
      assert.equal(response.status, 400, `reviewer ${reviewerId}`);
    }
    assert.deepEqual({ ...(await sql`select status, reviewer_id from knowledge_articles where id=${article.id}`)[0] }, { status: 'draft', reviewer_id: null });
    const accepted = await call(patchArticleRoute, `/api/knowledge/${article.id}?companyId=${companyId}`, technicianSession, { method: 'PATCH', params: { articleId: article.id }, body: { action: 'review', reviewerId: reviewerTechnician.id } });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.equal((await accepted.json()).article.reviewerId, reviewerTechnician.id);
  });

  await t.test('creating or reassigning a problem with a non-staff owner is rejected with 400', async () => {
    for (const [number, ownerId] of [['PR-OWNER-REQ', requesterId], ['PR-OWNER-APPROVER', approver.id], ['PR-OWNER-FOREIGN', otherCompanyTechnician.id]]) {
      const response = await call(createProblemRoute, `/api/problems?companyId=${companyId}`, technicianSession, { method: 'POST', body: { number, title: 'Owner check', description: 'Owner must be staff', ownerId } });
      assert.equal(response.status, 400, number);
    }
    assert.equal((await sql`select count(*)::int as n from problems where company_id=${companyId} and number like 'PR-OWNER-%'`)[0].n, 0);
    await assert.rejects(() => createProblem(companyId, userId, 'it_manager', { number: 'PR-OWNER-SERVICE', title: 'Owner check', description: 'Owner must be staff', ownerId: requesterId }), ValidationError);

    const created = await call(createProblemRoute, `/api/problems?companyId=${companyId}`, technicianSession, { method: 'POST', body: { number: 'PR-OWNER-STAFF', title: 'Owner check', description: 'Owner must be staff', ownerId: reviewerTechnician.id } });
    assert.equal(created.status, 201, await created.clone().text());
    const { problem } = await created.json();
    const reassigned = await call(patchProblemRoute, `/api/problems/${problem.id}?companyId=${companyId}`, technicianSession, { method: 'PATCH', params: { problemId: problem.id }, body: { version: problem.version, ownerId: requesterId } });
    assert.equal(reassigned.status, 400);
    assert.equal((await sql`select owner_id from problems where id=${problem.id}`)[0].owner_id, reviewerTechnician.id);
  });
});
