import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './integration-support.mjs';
import { acceptInvitation, createSession, getSession } from '../lib/auth/service.ts';
import { hashPassword, tokenDigest } from '../lib/auth/crypto.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { updatePerson } from '../lib/people/service.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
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

test('membership changes invalidate company invitations and redemption preserves current access', async (t) => {
  const { sql, companyId, otherCompanyId, addUser, trackUser } = await fixture(t);
  const admin = await addUser('admin');
  const deputy = await addUser('admin');
  const shared = await addUser('technician');
  const otherAdmin = await addUser('admin', otherCompanyId);
  const password = 'Fictional invitation password 123!';
  const passwordHash = await hashPassword(password);
  await sql`update users set password_hash=${passwordHash} where id in (${deputy.id}, ${shared.id})`;
  await sql`insert into memberships (company_id, user_id, role) values (${otherCompanyId}, ${shared.id}, 'requester')`;

  const oldAdmin = await sendInvitation(companyId, admin.id, 'admin', deputy.email, 'admin');
  const oldTechnician = await sendInvitation(companyId, admin.id, 'admin', shared.email, 'technician');
  const otherCompany = await sendInvitation(otherCompanyId, otherAdmin.id, 'admin', shared.email, 'requester');
  await updatePerson(companyId, admin.id, 'admin', deputy.id, { role: 'requester' });
  await updatePerson(companyId, admin.id, 'admin', shared.id, { active: false });

  const [adminGrant] = await sql`select used_at from invitations where id=${oldAdmin.id}`;
  const [technicianGrant] = await sql`select used_at from invitations where id=${oldTechnician.id}`;
  const [otherGrant] = await sql`select used_at from invitations where id=${otherCompany.id}`;
  assert.ok(adminGrant.used_at);
  assert.ok(technicianGrant.used_at);
  assert.equal(otherGrant.used_at, null);

  // Outstanding grants from before invalidation was introduced must also respect current access.
  for (const [person, grantedRole, currentRole, active] of [
    [deputy, 'admin', 'requester', true],
    [shared, 'technician', 'technician', false],
  ]) {
    const token = randomUUID();
    await sql`insert into invitations (company_id, email, role, token_hash, expires_at, invited_by)
      values (${companyId}, ${person.email}, ${grantedRole}, ${tokenDigest(token)}, now() + interval '1 hour', ${admin.id})`;
    assert.equal(await acceptInvitation(token, 'Existing member', password), null);
    const [member] = await sql`select role, active from memberships where company_id=${companyId} and user_id=${person.id}`;
    assert.deepEqual(member, { role: currentRole, active });
    const [account] = await sql`select active, password_hash from users where id=${person.id}`;
    assert.deepEqual(account, { active: true, password_hash: passwordHash });
    const [sessions] = await sql`select count(*)::int as count from sessions where user_id=${person.id}`;
    assert.equal(sessions.count, 0);
  }

  const email = `new-member-${randomUUID()}@example.test`;
  const current = await sendInvitation(companyId, admin.id, 'admin', email, 'technician');
  const jobs = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='invitation'`;
  const mail = jobs.map(({ payload }) => unseal(payload)).find(({ invitationId }) => invitationId === current.id);
  assert.ok(mail);
  const token = new URL(mail.actionUrl).searchParams.get('token');
  const accepted = await acceptInvitation(token, 'New member', password);
  assert.ok(accepted);
  const session = await getSession(accepted.token, companyId);
  assert.ok(session);
  trackUser(session.user.id);
  assert.equal(session.user.email, email);
  assert.equal(session.membership.role, 'technician');
});
