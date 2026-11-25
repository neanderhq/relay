import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { requireDatabaseUrl } from './integration-support.mjs';
process.env.RELAY_QUEUE_SECRET = 'isolated-integration-test-queue-secret-32-characters';
test('PostgreSQL identity schema is reachable for two-company fixtures', async () => {
  const databaseUrl = requireDatabaseUrl();
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { prepare: false });
  try {
    const suffix = Date.now().toString();
    const [companyA] = await sql`insert into companies (name, slug) values (${`Company A ${suffix}`}, ${`company-a-${suffix}`}) returning id`;
    const [companyB] = await sql`insert into companies (name, slug) values (${`Company B ${suffix}`}, ${`company-b-${suffix}`}) returning id`;
    const { hashPassword } = await import('../lib/auth/crypto.ts');
    const [user] = await sql`insert into users (email, name, password_hash) values (${`person-${suffix}@example.test`}, 'Test Person', ${await hashPassword('correct horse battery staple')}) returning id`;
    await sql`insert into memberships (user_id, company_id, role) values (${user.id}, ${companyA.id}, 'admin'), (${user.id}, ${companyB.id}, 'requester')`;
    const { createSession, getSession, requestRecovery, resetPassword } = await import('../lib/auth/service.ts');
    const { createPerson, listPeople, updatePerson } = await import('../lib/people/service.ts');
    const token = await createSession(user.id);
    assert.equal((await getSession(token, companyA.id)).membership.role, 'admin');
    assert.equal((await getSession(token, '00000000-0000-0000-0000-000000000000')), null);
    const recovery = await requestRecovery(`person-${suffix}@example.test`);
    assert.ok(recovery);
    assert.equal(await resetPassword(recovery, 'new secure password 123'), true);
    assert.equal(await resetPassword(recovery, 'another secure password 123'), false);
    assert.equal(await getSession(token, companyA.id), null);
    await sql`update users set active = true where id = ${user.id}`;
    const createdPerson = await createPerson(companyA.id, user.id, 'admin', { email: `other-${suffix}@example.test`, name: 'Other Person', password: 'correct horse battery staple', role: 'requester' });
    assert.equal((await listPeople(companyA.id)).people.some((person) => person.id === createdPerson.id), true);
    assert.equal((await listPeople(companyB.id)).people.some((person) => person.id === createdPerson.id), false);
    await assert.rejects(() => updatePerson(companyA.id, user.id, 'admin', user.id, { active: false }), /retain an active admin/);
    await updatePerson(companyA.id, user.id, 'admin', createdPerson.id, { role: 'admin' });
    const { tokenDigest } = await import('../lib/auth/crypto.ts');
    const pendingRecovery = `pending-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${createdPerson.id}, ${tokenDigest(pendingRecovery)}, now() + interval '1 hour')`;
    await updatePerson(companyA.id, user.id, 'admin', createdPerson.id, { active: false });
    assert.equal(await resetPassword(pendingRecovery, 'NewSafePass123!'), false);
    assert.ok((await sql`select used_at from recovery_tokens where token_hash=${tokenDigest(pendingRecovery)}`)[0].used_at);
    await assert.rejects(() => updatePerson(companyB.id, user.id, 'admin', createdPerson.id, { active: true }), /Person not found/);
    const expiredToken = `expired-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${user.id}, ${tokenDigest(expiredToken)}, now() - interval '1 minute')`;
    assert.equal(await resetPassword(expiredToken, 'new secure password 123'), false);
    const inactiveToken = `inactive-${suffix}`;
    await sql`insert into recovery_tokens (user_id, token_hash, expires_at) values (${user.id}, ${tokenDigest(inactiveToken)}, now() + interval '1 hour')`;
    await sql`update users set active = false where id = ${user.id}`;
    assert.equal(await resetPassword(inactiveToken, 'new secure password 123'), false);
    assert.equal(await getSession(token, companyA.id), null);
    await sql`delete from companies where id in (${companyA.id}, ${companyB.id})`;
  } finally { await sql.end();  }
});

after(async () => { if (process.env.DATABASE_URL) { const { getSql } = await import('../db/client.ts'); await getSql().end({ timeout: 5 }); } });
