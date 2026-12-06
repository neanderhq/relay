import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export const managedMailSettings = {
  NEANDER_EMAIL_API_URL: 'https://managed-email.example.invalid',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'fixture-aws-access-key',
  AWS_SECRET_ACCESS_KEY: 'fictional-local-signing-secret',
};

export function setManagedMailEnv(t, overrides) {
  const values = { ...managedMailSettings, ...overrides };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

export function assertSigned(init) {
  const headers = new Headers(init.headers);
  assert.match(headers.get('authorization') ?? '', /^AWS4-HMAC-SHA256 Credential=fixture-aws-access-key\/\d{8}\/us-east-1\/execute-api\/aws4_request,/);
  assert.match(headers.get('x-amz-date') ?? '', /^\d{8}T\d{6}Z$/);
  return headers;
}

export function incoming(overrides) {
  const receiptId = randomUUID().replaceAll('-', '');
  return {
    receipt_id: receiptId, from: 'member@example.invalid', to: ['mailbox@example.invalid'],
    received_at: new Date().toISOString(), sender_authenticated: true,
    subject: 'Fictional service request', text: 'Please help with the projector.', text_truncated: false,
    message_id: '<' + receiptId + '@example.invalid>', in_reply_to: '', references: '', headers: {},
    ...overrides,
  };
}

export function inboxFixture(messages) {
  return async (url, init) => {
    assert.equal(new URL(url).pathname, '/v1/inbox');
    assert.equal(init.method, 'GET');
    assertSigned(init);
    return Response.json({ messages, cursor: null });
  };
}
