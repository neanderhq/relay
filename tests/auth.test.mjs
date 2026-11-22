import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword, newOpaqueToken, tokenDigest, verifyPassword } from '../lib/auth/crypto.ts';
import { can, sameCompany, sessionIsValid } from '../lib/auth/authorization.ts';

const companyA = '00000000-0000-0000-0000-000000000001';
const companyB = '00000000-0000-0000-0000-000000000002';
const requesterA = { userId: 'u1', companyId: companyA, role: 'requester', active: true, userActive: true };

test('synthetic two-company fixtures enforce role and tenant boundaries', () => {
  assert.equal(can(requesterA, 'requester'), true);
  assert.equal(can(requesterA, 'admin'), false);
  assert.equal(sameCompany(requesterA, companyA), true);
  assert.equal(sameCompany(requesterA, companyB), false);
  assert.equal(can({ ...requesterA, active: false }, 'requester'), false);
  assert.equal(can({ ...requesterA, userActive: false }, 'requester'), false);
});

test('password hashes and opaque tokens are one-way and passwords verify', async () => {
  const password = 'correct horse battery staple'; const hash = await hashPassword(password);
  assert.notEqual(hash, password); assert.equal(await verifyPassword(password, hash), true); assert.equal(await verifyPassword('wrong password', hash), false);
  const token = newOpaqueToken(); assert.notEqual(tokenDigest(token), token); assert.notEqual(tokenDigest(token), tokenDigest(newOpaqueToken()));
});

test('expired, revoked, deactivated and password-changed sessions are denied', () => {
  const created = new Date(Date.now() - 10_000); const base = { revokedAt: null, expiresAt: new Date(Date.now() + 10_000), createdAt: created };
  assert.equal(sessionIsValid(base, { active: true, passwordChangedAt: created }), true);
  assert.equal(sessionIsValid({ ...base, revokedAt: new Date() }, { active: true, passwordChangedAt: created }), false);
  assert.equal(sessionIsValid({ ...base, expiresAt: new Date(Date.now() - 1) }, { active: true, passwordChangedAt: created }), false);
  assert.equal(sessionIsValid(base, { active: false, passwordChangedAt: created }), false);
  assert.equal(sessionIsValid(base, { active: true, passwordChangedAt: new Date() }), false);
});
