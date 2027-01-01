import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canManageRole } from '../lib/people/service.ts';
import { parseEmployeeCsv } from '../lib/people/csv.ts';
import { csvCell } from '../lib/csv.ts';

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

test('workspace exposes all offer navigation areas and links available modules', async () => {
  const navigation = await readFile(new URL('../components/app-header.tsx', import.meta.url), 'utf8');
  for (const area of ['People', 'Tickets', 'Catalog', 'SLAs', 'Assets', 'Problems', 'Changes', 'Knowledge', 'Reports', 'Settings']) assert.match(navigation, new RegExp(`'${area}'`));
  const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /if \(!current\) return null;/);
  const shell = await readFile(new URL('../components/app-header.tsx', import.meta.url), 'utf8');
  assert.match(shell, /if \(!name\) return <LoginForm/);
});

test('invitation acceptance page is available at the emailed path and uses the accept flow', async () => {
  const page = await readFile(new URL('../app/invitations/accept/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /useSearchParams/);
  assert.match(page, /<Suspense/);
  assert.match(page, /\/api\/auth\/invitations\/accept/);
  assert.match(page, /password: data\.get\('password'\)/);
  assert.match(page, /location\.replace\('\/'\)/);
  assert.equal(new URL('https://relay.example/invitations/accept?token=x').pathname, '/invitations/accept');
});

test('catalog approval reassignment is manager-only and excludes the actor', async () => {
  const page = await readFile(new URL('../app/catalog/[requestId]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /\['admin','it_manager'\]\.includes\(role\).*Reassign/s);
  assert.match(page, /p\.id !== actor/);
  assert.match(page, /a\.approverName \?\? 'Unknown user'/);
  assert.doesNotMatch(page, /\?\? a\.approverId/);
  const peoplePage = await readFile(new URL('../app/people/page.tsx', import.meta.url), 'utf8');
  assert.match(peoplePage, /Saved\. The invitation email is queued for delivery\./);
  assert.match(peoplePage, /path === '\/invitations'/);
  assert.doesNotMatch(peoplePage, /remain queued until a mail worker is configured/);
});

test('person ID displays use names with an Unknown user fallback', async () => {
  for (const path of ['../app/catalog/[requestId]/page.tsx', '../app/changes/page.tsx', '../app/problems/page.tsx', '../app/knowledge/page.tsx', '../app/assets/page.tsx', '../app/reports/page.tsx']) {
    const page = await readFile(new URL(path, import.meta.url), 'utf8');
    assert.match(page, /Unknown user/, path);
  }
});

test('CSV formula guards cover tab and carriage-return prefixes', () => {
  assert.equal(csvCell('\t=1'), `"'\t=1"`);
  assert.equal(csvCell('\r=1'), `"'\r=1"`);
  assert.throws(() => parseEmployeeCsv('email,name,role,department,site,group\na@example.test,"\t=1",requester,,,'), /formula-like/);
  assert.throws(() => parseEmployeeCsv('email,name,role,department,site,group\na@example.test,"\r=1",requester,,,'), /formula-like/);
});
