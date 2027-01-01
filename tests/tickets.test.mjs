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

test('portal links to available ticket, knowledge, and reports modules', async () => {
  const navigation = await readFile(new URL('../components/app-header.tsx', import.meta.url), 'utf8');
  for (const path of ['/tickets', '/catalog', '/knowledge', '/reports']) assert.match(navigation, new RegExp(`\\['${path}',`));
  const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /href="\/tickets#submit-request"/);
});
