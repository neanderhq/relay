import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server.js';
import { proxy } from '../proxy.ts';
test('cookie mutations and sign-in refuse foreign and missing origins', () => {
  const previous = process.env.RELAY_PUBLIC_URL;
  process.env.RELAY_PUBLIC_URL = 'https://relay.example.test';
  try {
    for (const path of ['/api/auth/sign-in', '/api/auth/sign-out', '/api/tickets']) {
      for (const origin of [undefined, 'https://sibling.example.test']) {
        assert.equal(proxy(new NextRequest('https://relay.example.test' + path, { method: 'POST', headers: origin ? { origin } : {} })).status, 403);
      }
      assert.equal(proxy(new NextRequest('https://relay.example.test' + path, { method: 'POST', headers: { origin: 'https://relay.example.test' } })).status, 200);
    }
    assert.equal(proxy(new NextRequest('https://relay.example.test/api/mail/inbound', { method: 'POST' })).status, 403);
    for (const path of ['/api/jobs/tick', '/api/auth/recovery/break-glass']) assert.equal(proxy(new NextRequest('https://relay.example.test' + path, { method: 'POST' })).status, 200);
  } finally { if (previous === undefined) delete process.env.RELAY_PUBLIC_URL; else process.env.RELAY_PUBLIC_URL = previous; }
});
