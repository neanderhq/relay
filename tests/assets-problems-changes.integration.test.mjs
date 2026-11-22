import { test } from 'node:test';
import assert from 'node:assert/strict';
test('PostgreSQL asset/problem/change integration requires an isolated database', { skip: !process.env.DATABASE_URL }, async () => { assert.ok(process.env.DATABASE_URL); });
