import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { IdentityUnavailable } from '../lib/auth/managed-identity.ts';
import { firstPublisherEmail } from '../lib/auth/publisher.ts';

test('shared first-publisher lookup uses the runtime adapter and requires its HTTPS origin', async (t) => {
  const originalEnv = process.env;
  const origin = 'https://runtime.example.test';
  process.env = {
    ...originalEnv,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: origin + '/cloud/auth/first-publisher',
    NEANDER_PUBLISHED_RUNTIME_URL: origin + ':443',
    NEANDER_AUTH_PROJECT_ID: 'demo-relay',
    NEANDER_AUTH_TENANT_ID: 'test-tenant',
    NEANDER_AUTH_API_KEY: 'relay-fixture-key',
    NEANDER_AUTH_PROVIDERS: 'password',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    RELAY_PUBLIC_URL: 'https://relay.example.test',
  };
  t.after(() => { process.env = originalEnv; });

  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email: 'owner@example.test' }));
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === './publisher.cjs') {
      return { requestFirstPublisher };
    }
    return originalRequire.call(this, name);
  });
  const directFetch = t.mock.method(globalThis, 'fetch', () => {
    assert.fail('Shared publisher lookup must use the mounted adapter');
  });

  assert.equal(await firstPublisherEmail(), 'owner@example.test');

  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://other.example.test/cloud/auth/first-publisher';
  await assert.rejects(firstPublisherEmail, IdentityUnavailable);
  process.env.NEANDER_PUBLISHED_RUNTIME_URL = 'http://127.0.0.1:8042';
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'http://127.0.0.1:8042/cloud/auth/first-publisher';
  await assert.rejects(firstPublisherEmail, IdentityUnavailable);

  assert.equal(requestFirstPublisher.mock.callCount(), 1);
  assert.equal(directFetch.mock.callCount(), 0);
});

function publisherEnvironment(t, overrides) {
  const originalEnv = process.env;
  process.env = {
    ...originalEnv,
    NEANDER_AUTH_FIRST_PUBLISHER_URL: 'https://runtime.example.test/cloud/auth/first-publisher',
    NEANDER_PUBLISHED_RUNTIME_URL: 'https://runtime.example.test',
    NEANDER_AUTH_PROJECT_ID: 'demo-relay',
    NEANDER_AUTH_TENANT_ID: 'test-tenant',
    NEANDER_AUTH_API_KEY: 'relay-fixture-key',
    NEANDER_AUTH_PROVIDERS: 'password',
    RELAY_PUBLIC_URL: 'https://relay.example.test',
    ...overrides,
  };
  for (const [name, value] of Object.entries(overrides)) if (value === undefined) delete process.env[name];
  t.after(() => { process.env = originalEnv; });
}

function mockAdapter(t, requestFirstPublisher) {
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === './publisher.cjs') return { requestFirstPublisher };
    return originalRequire.call(this, name);
  });
}

test('an unknown credential mode is refused before any credential or request', async (t) => {
  publisherEnvironment(t, { NEANDER_AUTH_CREDENTIAL_MODE: 'service-account-key' });
  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email: 'owner@example.test' }));
  mockAdapter(t, requestFirstPublisher);
  const directFetch = t.mock.method(globalThis, 'fetch', () => assert.fail('An unknown mode must not call the publisher'));

  await assert.rejects(firstPublisherEmail, IdentityUnavailable);
  assert.equal(requestFirstPublisher.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});

test('an app-pass adapter failure does not fall back to native credentials', async (t) => {
  publisherEnvironment(t, { NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass' });
  const directFetch = t.mock.method(globalThis, 'fetch', () => assert.fail('A failed app pass must not call the publisher directly'));

  for (const failure of [
    async () => { throw new Error('adapter unavailable'); },
    async () => new Response('unavailable', { status: 503 }),
    async () => new Response('not json', { status: 200 }),
    async () => Response.json({ email: '' }),
  ]) {
    const requestFirstPublisher = t.mock.fn(failure);
    mockAdapter(t, requestFirstPublisher);
    await assert.rejects(firstPublisherEmail, IdentityUnavailable);
    assert.equal(requestFirstPublisher.mock.callCount(), 1);
    Module.prototype.require.mock.restore();
  }
  const pending = t.mock.fn(async () => new Response(null, { status: 409 }));
  mockAdapter(t, pending);
  await assert.rejects(firstPublisherEmail, (error) => error.status === 409);
  assert.equal(directFetch.mock.callCount(), 0);
});

for (const [label, mode] of [['explicit google-id-token mode', 'google-id-token'], ['the absent legacy binding', undefined]]) {
  test(`${label} refuses a published lookup`, async (t) => {
    publisherEnvironment(t, { NEANDER_AUTH_CREDENTIAL_MODE: mode });
    const requestFirstPublisher = t.mock.fn(async () => assert.fail('Unsupported mode must not use the runtime adapter'));
    mockAdapter(t, requestFirstPublisher);
    const directFetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unsupported mode must not call the publisher'));
    await assert.rejects(firstPublisherEmail, IdentityUnavailable);
    assert.equal(directFetch.mock.callCount(), 0);
    assert.equal(requestFirstPublisher.mock.callCount(), 0);
  });
}

test('Preview first publisher uses the mounted owner helper and requires the owner', async (t) => {
  publisherEnvironment(t, {
    NEANDER_AUTH_FIRST_PUBLISHER_URL: undefined,
    NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: '/runtime/preview.cjs',
  });
  const requestPreviewOwner = t.mock.fn(async () => 'owner@example.test');
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === '/runtime/preview.cjs') return { requestPreviewOwner };
    return originalRequire.call(this, name);
  });
  assert.equal(await firstPublisherEmail(), 'owner@example.test');
  requestPreviewOwner.mock.mockImplementation(async () => null);
  await assert.rejects(firstPublisherEmail, { status: 403 });
});
