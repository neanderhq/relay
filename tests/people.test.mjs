import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canManageRole } from '../lib/people/service.ts';
import { parseEmployeeCsv } from '../lib/people/csv.ts';

test('people role policy allows admins and limits IT managers', () => {
  assert.equal(canManageRole('admin', 'admin'), true);
  assert.equal(canManageRole('it_manager', 'technician'), true);
  assert.equal(canManageRole('it_manager', 'admin'), false);
  assert.equal(canManageRole('technician', 'requester'), false);
});

test('employee CSV parser validates headers, duplicates, and formula-like values', () => {
  const csv = 'email,name,role,department,site,group\nana@example.test,Ana Requester,requester,IT,Rome,Support';
  assert.deepEqual(parseEmployeeCsv(csv)[0], { email: 'ana@example.test', name: 'Ana Requester', role: 'requester', department: 'IT', site: 'Rome', group: 'Support' });
  assert.throws(() => parseEmployeeCsv('name,email,role,department,site,group\nAna,ana@example.test,requester,,,,'), /headers/);
  assert.throws(() => parseEmployeeCsv(`${csv}\nana@example.test,Another,requester,,,`), /duplicate email/);
  assert.throws(() => parseEmployeeCsv('email,name,role,department,site,group\nana@example.test,+SUM(1),requester,,,'), /formula-like/);
});

test('workspace exposes all offer navigation areas and honest planned states', async () => {
  const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  for (const area of ['People', 'Tickets', 'Catalog', 'SLAs', 'Assets', 'Problems', 'Changes', 'Knowledge', 'Reports']) assert.match(page, new RegExp(area));
  assert.match(page, /coming next/);
  assert.match(page, /Current authentication state/);
});

test('invitation acceptance page is available at the emailed path and uses the accept flow', async () => {
  const page = await readFile(new URL('../app/invitations/accept/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /useSearchParams/);
  assert.match(page, /<Suspense/);
  assert.match(page, /\/api\/auth\/invitations\/accept/);
  assert.match(page, /name, password/);
  assert.match(page, /router\.replace\('\/'\)/);
});
