import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initializePassword, IdentityMismatch } from '../lib/auth/managed-identity.ts';

const projectId = 'relay-test-project';
const tenantId = 'relay-test-tenant';
const realm = projectId + '/' + tenantId + '/';
const account = { email: 'seeded@relay.test', name: 'Seeded Relay user', managedIdentity: realm + 'relay-user' };
const password = 'relay-fictional-password';
process.env.NEANDER_AUTH_PROJECT_ID = projectId;
process.env.NEANDER_AUTH_TENANT_ID = tenantId;

async function checkEnrollment(t, { assignedUid, lostReply = false }) {
  let user;
  const runtime = {
    tenant: {
      async getUserByEmail(email) {
        assert.equal(email, account.email);
        if (!user) throw Object.assign(new Error('Fixture user does not exist'), { code: 'auth/user-not-found' });
        return user;
      },
      async verifyIdToken(token, checkRevoked) {
        assert.equal(token, 'fixture-id-token');
        assert.equal(checkRevoked, true);
        return { uid: assignedUid, email: account.email, firebase: { tenant: tenantId } };
      },
    },
    realm, tenantId, apiKey: 'fixture-api-key', emulator: false,
    endpoint: 'https://identitytoolkit.googleapis.com',
    getAccessToken: async () => 'fixture-access-token',
  };
  let enrollmentCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    const body = JSON.parse(options.body);
    assert.equal(options.method, 'POST');
    if (pathname.endsWith('/accounts:batchCreate')) {
      enrollmentCalls += 1;
      assert.equal(pathname, `/v1/projects/${projectId}/tenants/${tenantId}/accounts:batchCreate`);
      assert.equal(options.headers.authorization, 'Bearer fixture-access-token');
      assert.equal(body.allowOverwrite, false);
      assert.equal(body.sanityCheck, true);
      assert.equal(body.hashAlgorithm, 'STANDARD_SCRYPT');
      assert.equal(body.users.length, 1);
      const [pending] = body.users;
      assert.equal(pending.localId, 'relay-user');
      assert.equal(pending.email, account.email);
      assert.equal(Buffer.from(pending.passwordHash, 'base64').length, 32);
      assert.equal(Buffer.from(pending.salt, 'base64').length, 16);
      assert.equal(JSON.stringify(body).includes(password), false);
      user = { uid: assignedUid, disabled: false };
      if (lostReply) throw new Error('Fixture response lost after enrollment');
      return Response.json(assignedUid === 'relay-user' ? {} : { error: [{ index: 0, message: 'DUPLICATE_EMAIL' }] });
    }
    assert.equal(pathname, '/v1/accounts:signInWithPassword');
    assert.equal(body.tenantId, tenantId);
    assert.equal(body.password, password);
    return Response.json({ idToken: 'fixture-id-token' });
  });

  const enrollment = initializePassword(runtime, account, password);
  if (assignedUid === 'relay-user') {
    assert.deepEqual(await enrollment, { managedIdentity: account.managedIdentity, passwordHash: 'managed' });
  } else {
    await assert.rejects(enrollment, IdentityMismatch);
  }
  assert.equal(enrollmentCalls, 1);
}

test('a lost tenant import response is recovered by checking the expected user and password', async (t) => {
  await checkEnrollment(t, { assignedUid: 'relay-user', lostReply: true });
});

test('a tenant import rejection never links an account with a different UID', async (t) => {
  await checkEnrollment(t, { assignedUid: 'another-user' });
});
