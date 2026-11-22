import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { derivePriority } from '../lib/tickets/service.ts';

test('ticket priority is derived from impact and urgency', () => {
  assert.equal(derivePriority(1, 1), 'p1');
  assert.equal(derivePriority(1, 3), 'p2');
  assert.equal(derivePriority(3, 3), 'p3');
  assert.equal(derivePriority(4, 4), 'p4');
  assert.throws(() => derivePriority(0, 2), /Impact/);
});

test('portal exposes ticket entry point while future scope stays honest', async () => {
  const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /Open ticket workspace/);
  assert.match(page, /Catalog/);
  assert.match(page, /coming next/);
});
