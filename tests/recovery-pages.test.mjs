import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('password recovery pages call the existing request and reset APIs with the email token', async () => {
  const [forgot, reset] = await Promise.all([
    readFile(new URL('../app/forgot-password/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/reset/page.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(forgot, /fetch\('\/api\/auth\/recovery\/request'/);
  assert.match(forgot, /name="email" type="email"/);
  assert.match(reset, /useSearchParams\(\)\.get\('token'\)/);
  assert.match(reset, /fetch\('\/api\/auth\/recovery\/reset'/);
  assert.match(reset, /name="password" type="password"/);
});
