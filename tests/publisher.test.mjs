import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { GoogleAuth } from 'google-auth-library';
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
  const nativeCredentials = t.mock.method(GoogleAuth.prototype, 'getIdTokenClient', () => {
    assert.fail('Shared publisher lookup must not request a Google identity token');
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
  assert.equal(nativeCredentials.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});
