import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fixture } from './integration-support.mjs';
import { createSession } from '../lib/auth/service.ts';
import { GET as getDirectory } from '../app/api/people/directory/route.ts';

test('technician directory smoke supports Changes, Knowledge, and Problems', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  const technician = await addUser('technician');
  const technicianToken = await createSession(technician.id);
  const activeRequester = await addUser('requester', companyId, 'Active requester');
  const inactiveMember = await addUser('technician', companyId, 'Inactive member');
  await sql`update memberships set active = false where company_id = ${companyId} and user_id = ${inactiveMember.id}`;
  const activeUserOtherCompany = await addUser('technician', otherCompanyId, 'Other company technician');

  const response = await getDirectory(new Request(`http://localhost/api/people/directory?companyId=${companyId}`, {
    headers: { cookie: `relay_session=${encodeURIComponent(technicianToken)}` },
  }));
  assert.equal(response.status, 200);
  const { people } = await response.json();
  assert.ok(people.some((person) => person.id === technician.id));
  assert.ok(people.some((person) => person.id === activeRequester.id));
  assert.ok(!people.some((person) => person.id === inactiveMember.id));
  assert.ok(!people.some((person) => person.id === activeUserOtherCompany.id));
  assert.ok(people.every((person) => Object.keys(person).sort().join(',') === 'id,name'));

  for (const page of ['changes', 'knowledge', 'problems']) {
    const source = await readFile(new URL(`../app/${page}/page.tsx`, import.meta.url), 'utf8');
    assert.match(source, /\/api\/people\/directory/, `${page} must load the signed-in directory`);
    assert.doesNotMatch(source, /\/api\/people\?/, `${page} must not call the manager-only endpoint`);
  }

  const unauthorized = await getDirectory(new Request(`http://localhost/api/people/directory?companyId=${companyId}`));
  assert.equal(unauthorized.status, 401);
});
