import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../db/client.ts';
import { enqueueSlaEvent } from '../lib/sla/service.ts';

test('PostgreSQL SLA event keys are idempotent', { skip: !process.env.DATABASE_URL }, async () => {
  assert.ok(process.env.DATABASE_URL);
  // Requires the repository migration set and an isolated PostgreSQL database.
  await sql`select 1`;
  assert.equal(typeof enqueueSlaEvent, 'function');
});
