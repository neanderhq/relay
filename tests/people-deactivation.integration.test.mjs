import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './integration-support.mjs';
import { POST as acceptInvitationRoute } from '../app/api/auth/invitations/accept/route.ts';
import { POST as requestRecoveryRoute } from '../app/api/auth/recovery/request/route.ts';
import { POST as resetPasswordRoute } from '../app/api/auth/recovery/reset/route.ts';
import { POST as signInRoute } from '../app/api/auth/sign-in/route.ts';
import { GET as listPeopleRoute, POST as importPeopleRoute } from '../app/api/people/route.ts';
import { PATCH as updatePersonRoute } from '../app/api/people/[userId]/route.ts';
import { acceptInvitation, createSession, getSession, requestBreakGlassRecovery } from '../lib/auth/service.ts';
import { hashPassword, tokenDigest } from '../lib/auth/crypto.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { updatePerson } from '../lib/people/service.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
import { createArticle, listArticles } from '../lib/knowledge/service.ts';

test('CSV imports require a current invitation before sign-in or recovery', async (t) => {
  const { sql, companyId, addUser, trackUser } = await fixture(t);
  const admin = await addUser('admin');
  const cookie = 'relay_session=' + await createSession(admin.id);
  const email = `staff-${randomUUID()}@example.test`;
  const pendingOwnerEmail = `owner-${randomUUID()}@example.test`;
  const password = 'Fictional imported employee password';
  const newPassword = 'Fictional recovered employee password';
  const peoplePath = '/api/people';
  const company = '?companyId=' + companyId;
  const request = (path, body, method = 'POST', sessionCookie = '') => new Request('http://localhost' + path, {
    method, headers: { 'content-type': 'application/json', ...(sessionCookie ? { cookie: sessionCookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const preview = await importPeopleRoute(request(peoplePath + company, {
    type: 'import',
    csv: `email,name,role,department,site,group\n${email},Imported Staff,admin,,,\n${pendingOwnerEmail},Imported Owner,requester,,,\n`,
    idempotencyKey: randomUUID(),
  }, 'POST', cookie));
  assert.equal(preview.status, 200);
  const { batch } = await preview.json();
  const imported = await importPeopleRoute(request(peoplePath + company, { type: 'apply_import', batchId: batch.id }, 'POST', cookie));
  assert.equal(imported.status, 200);
  const [person] = await sql`select id from users where email=${email}`;
  const [pendingOwner] = await sql`select id from users where email=${pendingOwnerEmail}`;
  trackUser(person.id);
  trackUser(pendingOwner.id);
  const updatePersonFromDirectory = (body, userId = person.id) => updatePersonRoute(
    request(peoplePath + '/' + userId + company, body, 'PATCH', cookie), { params: Promise.resolve({ userId }) },
  );
  const directoryPerson = async () => {
    const response = await listPeopleRoute(request(peoplePath + company, null, 'GET', cookie));
    assert.equal(response.status, 200);
    return (await response.json()).people.find(({ id }) => id === person.id);
  };
  assert.equal((await directoryPerson()).awaitingInvitation, true);
  assert.equal((await directoryPerson()).active, false);
  assert.equal((await updatePersonFromDirectory({ active: true })).status, 409);

  const invitationToken = async (id) => {
    const jobs = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='invitation'`;
    const mail = jobs.map(({ payload }) => unseal(payload)).find(({ invitationId }) => invitationId === id);
    assert.ok(mail);
    return new URL(mail.actionUrl).searchParams.get('token');
  };
  const accept = (token) => acceptInvitationRoute(request('/api/auth/invitations/accept', { token, name: 'Imported Staff', password }));
  const [importGrant] = await sql`select id from invitations where company_id=${companyId} and email=${email}`;
  await sql`update invitations set expires_at=now()-interval '1 hour' where id=${importGrant.id}`;
  const expired = await accept(await invitationToken(importGrant.id));
  assert.equal(expired.status, 400);
  assert.equal(expired.headers.get('set-cookie'), null);
  const recoveryRequest = () => requestRecoveryRoute(request('/api/auth/recovery/request', { email }));
  assert.deepEqual(await (await recoveryRequest()).json(), { ok: true });
  assert.equal((await sql`select id from recovery_tokens where user_id=${person.id}`).length, 0);
  assert.equal((await sql`select id from delivery_jobs where company_id=${companyId} and kind='password_reset'`).length, 0);

  // A previously issued fixture grant must also be rejected at redemption.
  const earlierGrant = randomUUID();
  await sql`insert into recovery_tokens(user_id, token_hash, expires_at)
    values (${person.id}, ${tokenDigest(earlierGrant)}, now() + interval '1 hour')`;
  const reset = (token) => resetPasswordRoute(request('/api/auth/recovery/reset', { token, password: newPassword }));
  assert.equal((await reset(earlierGrant)).status, 400);
  const denied = await signInRoute(request('/api/auth/sign-in', { email, password: newPassword }));
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('set-cookie'), null);
  assert.equal((await sql`select id from sessions where user_id=${person.id}`).length, 0);
  await sql`update companies set owner_email=${pendingOwnerEmail} where id=${companyId}`;
  assert.equal(await requestBreakGlassRecovery(companyId), false);

  const ownerGrant = randomUUID();
  await sql`insert into recovery_tokens
    (user_id, token_hash, expires_at, password_changed_at, break_glass_company_id, break_glass_owner_version)
    select u.id, ${tokenDigest(ownerGrant)}, now() + interval '1 hour', u.password_changed_at, c.id, c.recovery_owner_version
    from users u cross join companies c where u.id=${pendingOwner.id} and c.id=${companyId}`;
  await sql`insert into sessions (user_id, token_hash, expires_at)
    values (${pendingOwner.id}, ${tokenDigest(randomUUID())}, now() + interval '1 hour')`;
  const ownerCredentials = () => sql`select active, password_hash, managed_identity, password_changed_at
    from users where id=${pendingOwner.id}`;
  const ownerMembership = () => sql`select role, active, awaiting_invitation, invitation_enrollment_blocked
    from memberships where company_id=${companyId} and user_id=${pendingOwner.id}`;
  const ownerSessions = () => sql`select id, revoked_at from sessions where user_id=${pendingOwner.id}`;
  const credentialsBeforeReset = await ownerCredentials();
  const membershipBeforeReset = await ownerMembership();
  const sessionsBeforeReset = await ownerSessions();
  const ownerReset = await reset(ownerGrant);
  assert.equal(ownerReset.status, 400);
  assert.equal(ownerReset.headers.get('set-cookie'), null);
  assert.deepEqual(await ownerCredentials(), credentialsBeforeReset);
  assert.deepEqual(await ownerMembership(), membershipBeforeReset);
  assert.deepEqual(await ownerSessions(), sessionsBeforeReset);
  const [unusedOwnerGrant] = await sql`select used_at from recovery_tokens where token_hash=${tokenDigest(ownerGrant)}`;
  assert.equal(unusedOwnerGrant.used_at, null);

  assert.equal((await updatePersonFromDirectory({ active: false }, pendingOwner.id)).status, 200);
  const credentialsAfterDeactivation = await ownerCredentials();
  const sessionsAfterDeactivation = await ownerSessions();
  assert.ok(sessionsAfterDeactivation[0].revoked_at);
  const fresh = await sendInvitation(companyId, admin.id, 'admin', pendingOwnerEmail, 'requester');
  const rejected = await accept(await invitationToken(fresh.id));
  assert.equal(rejected.status, 400);
  assert.deepEqual(await rejected.json(), { error: 'Invalid or expired invitation' });
  assert.equal(rejected.headers.get('set-cookie'), null);
  assert.deepEqual([...(await ownerMembership())], [{
    role: 'requester', active: false, awaiting_invitation: true, invitation_enrollment_blocked: true,
  }]);
  assert.deepEqual(await ownerCredentials(), credentialsAfterDeactivation);
  assert.deepEqual(await ownerSessions(), sessionsAfterDeactivation);

  const toCancel = await sendInvitation(companyId, admin.id, 'admin', email, 'admin');
  assert.equal((await directoryPerson()).canCancelInvitation, true);
  assert.equal((await updatePersonFromDirectory({ reassignOnly: true })).status, 200);
  assert.equal((await directoryPerson()).canCancelInvitation, true);
  assert.equal((await updatePersonFromDirectory({ cancelInvitation: true })).status, 200);
  assert.equal((await directoryPerson()).canCancelInvitation, false);
  const cancelled = await accept(await invitationToken(toCancel.id));
  assert.equal(cancelled.status, 400);
  assert.equal(cancelled.headers.get('set-cookie'), null);

  const current = await sendInvitation(companyId, admin.id, 'admin', email, 'admin');
  const accepted = await accept(await invitationToken(current.id));
  assert.equal(accepted.status, 200);
  const sessionToken = accepted.headers.get('set-cookie')?.match(/^relay_session=([^;]+)/)?.[1];
  assert.equal((await getSession(sessionToken, companyId)).membership.role, 'admin');
  assert.equal((await directoryPerson()).awaitingInvitation, false);
  assert.equal((await directoryPerson()).active, true);
  await sql`update recovery_tokens set created_at=now()-interval '6 minutes' where user_id=${person.id}`;
  assert.deepEqual(await (await recoveryRequest()).json(), { ok: true });
  const [recovery] = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
  assert.ok(recovery);
  assert.equal((await reset(new URL(unseal(recovery.payload).actionUrl).searchParams.get('token'))).status, 200);
  assert.equal((await signInRoute(request('/api/auth/sign-in', { email, password: newPassword }))).status, 200);
});

test('deactivating the last active membership preserves enrollment in another company', async (t) => {
  const { sql, companyId, otherCompanyId, addUser } = await fixture(t);
  const admin = await addUser('admin');
  const otherAdmin = await addUser('admin', otherCompanyId);
  const shared = await addUser('technician');
  const password = 'Fictional existing employee password';
  const passwordHash = await hashPassword(password);
  await sql`update users set password_hash=${passwordHash} where id=${shared.id}`;
  await sql`insert into memberships (company_id, user_id, role, active, awaiting_invitation)
    values (${otherCompanyId}, ${shared.id}, 'admin', false, true)`;
  await sendInvitation(otherCompanyId, otherAdmin.id, 'admin', shared.email, 'admin');
  const [invitation] = await sql`select payload from delivery_jobs where company_id=${otherCompanyId} and kind='invitation'`;
  const invitationToken = new URL(unseal(invitation.payload).actionUrl).searchParams.get('token');

  const request = (path, body, method = 'POST', sessionToken) => new Request('http://localhost' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(sessionToken ? { cookie: 'relay_session=' + sessionToken } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const oldSession = await createSession(shared.id);
  assert.ok(await getSession(oldSession, companyId));
  const recoveryRequest = await requestRecoveryRoute(request('/api/auth/recovery/request', { email: shared.email }));
  assert.equal(recoveryRequest.status, 200);
  const [recovery] = await sql`select payload from delivery_jobs where company_id=${companyId} and kind='password_reset'`;
  assert.ok(recovery);
  const recoveryToken = new URL(unseal(recovery.payload).actionUrl).searchParams.get('token');

  const deactivated = await updatePersonRoute(request(`/api/people/${shared.id}?companyId=${companyId}`,
    { active: false }, 'PATCH', await createSession(admin.id)), { params: Promise.resolve({ userId: shared.id }) });
  assert.equal(deactivated.status, 200);

  const accepted = await acceptInvitationRoute(request('/api/auth/invitations/accept', { token: invitationToken, password }));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { companyId: otherCompanyId });
  const newSession = accepted.headers.get('set-cookie')?.match(/^relay_session=([^;]+)/)?.[1];
  assert.ok(newSession);
  const enrolled = await getSession(newSession, otherCompanyId);
  assert.equal(enrolled?.user.id, shared.id);
  assert.equal(enrolled?.membership.role, 'admin');
  assert.equal(await getSession(oldSession, otherCompanyId), null);
  const denied = await listPeopleRoute(request(`/api/people?companyId=${companyId}`, null, 'GET', newSession));
  assert.equal(denied.status, 403);

  const reset = await resetPasswordRoute(request('/api/auth/recovery/reset', {
    token: recoveryToken, password: 'Fictional replacement employee password',
  }));
  assert.equal(reset.status, 400);
  const [account] = await sql`select password_hash from users where id=${shared.id}`;
  assert.equal(account.password_hash, passwordHash);
});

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

async function waitForBlockedTransaction(sql, blockerPid, description) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const [waiter] = await sql`select pid from pg_locks
      where not granted and ${blockerPid}::integer = any(pg_blocking_pids(pid))`;
    if (waiter) return waiter.pid;
    await delay(20);
  }
  assert.fail(description);
}

test('invitation acceptance rejects an administrator grant revoked during redemption', async (t) => {
  const { sql, companyId, addUser } = await fixture(t);
  const admin = await addUser('admin');
  const deputy = await addUser('admin');
  const password = 'Fictional invitation password 123!';
  const passwordHash = await hashPassword(password);
  await sql`update users set password_hash=${passwordHash} where id=${deputy.id}`;
  const token = randomUUID();
  const [grant] = await sql`insert into invitations (company_id, email, role, token_hash, expires_at, invited_by)
    values (${companyId}, ${deputy.email}, 'admin', ${tokenDigest(token)}, now() + interval '1 hour', ${admin.id})
    returning id`;

  let revocation;
  let redemption;
  try {
    await sql.begin(async (guard) => {
      // Pause the People update at invitation invalidation while it holds the user's lock.
      await guard`select id from invitations where id=${grant.id} for update`;
      const [{ pid: guardPid }] = await guard`select pg_backend_pid() as pid`;
      revocation = updatePerson(companyId, admin.id, 'admin', deputy.id, { role: 'requester' });
      void revocation.catch(() => {});
      const revocationPid = await waitForBlockedTransaction(sql, guardPid, 'Revocation did not reach invitation invalidation');

      redemption = acceptInvitationRoute(new Request('http://localhost/api/auth/invitations/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, name: 'CI deputy', password }),
      }));
      void redemption.catch(() => {});
      // Release the guard only after PostgreSQL observes acceptance waiting on revocation.
      await waitForBlockedTransaction(sql, revocationPid, 'Invitation acceptance did not wait for revocation');
    });
  } finally {
    await Promise.allSettled([revocation, redemption]);
  }

  await revocation;
  const response = await redemption;
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid or expired invitation' });
  assert.equal(response.headers.get('set-cookie'), null);
  const [member] = await sql`select role, active from memberships where company_id=${companyId} and user_id=${deputy.id}`;
  assert.deepEqual(member, { role: 'requester', active: true });
  const [sessions] = await sql`select count(*)::int as count from sessions where user_id=${deputy.id}`;
  assert.equal(sessions.count, 0);
});
