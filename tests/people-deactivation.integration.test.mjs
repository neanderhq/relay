import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './integration-support.mjs';
import { createSession, getSession } from '../lib/auth/service.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { updatePerson } from '../lib/people/service.ts';
import { createArticle, listArticles } from '../lib/knowledge/service.ts';

test('company deactivation preserves another company membership and its session', async (t) => {
  const { sql, companyId, otherCompanyId, userId, addUser } = await fixture(t);
  const shared = await addUser('technician');
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${shared.id}, 'requester')`;
  const sharedToken = await createSession(shared.id);

  await updatePerson(companyId, userId, 'it_manager', shared.id, { active: false });

  assert.equal(await getSession(sharedToken, companyId), null);
  assert.ok(await getSession(sharedToken, otherCompanyId));
  const [sharedUser] = await sql`select active from users where id=${shared.id}`;
  const [sharedMembership] = await sql`select active from memberships where company_id=${otherCompanyId} and user_id=${shared.id}`;
  const [sharedSession] = await sql`select revoked_at from sessions where token_hash=${tokenDigest(sharedToken)} and user_id=${shared.id}`;
  assert.equal(sharedUser.active, true);
  assert.equal(sharedMembership.active, true);
  assert.equal(sharedSession.revoked_at, null);

  const localOnly = await addUser('technician');
  const [draft] = await createArticle(companyId, localOnly.id, 'technician', { title: 'Retained technician draft', body: 'Keep this draft after access is removed.', visibility: 'it_only' });
  const localToken = await createSession(localOnly.id);
  await updatePerson(companyId, userId, 'it_manager', localOnly.id, { active: false });
  assert.equal(await getSession(localToken, companyId), null);
  const [localUser] = await sql`select active from users where id=${localOnly.id}`;
  const [localSession] = await sql`select revoked_at from sessions where user_id=${localOnly.id}`;
  assert.equal(localUser.active, false);
  assert.ok(localSession.revoked_at);
  const retained = (await listArticles(companyId, 'it_manager', 'draft')).find((article) => article.id === draft.id);
  assert.equal(retained.body, 'Keep this draft after access is removed.');
});
