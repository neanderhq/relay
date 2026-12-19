import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { people, ticketData } from './template-fixtures.mjs';
import { freePort, waitReady } from './test-server.mjs';

const exec = promisify(execFile);
const container = 'relay-gallery-' + randomUUID();
const docker = (...args) => exec('docker', args, { timeout: 120000 });
const secret = () => randomBytes(32).toString('hex');
const password = secret();
const port = await freePort();
const origin = 'http://127.0.0.1:' + port;
let server, browser;
try {
  await exec('docker', ['run', '-d', '--rm', '--name', container, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD', 'postgres:16-alpine'], { env: { ...process.env, POSTGRES_PASSWORD: password }, timeout: 120000 });
  const { stdout } = await docker('port', container, '5432/tcp');
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC',
    DATABASE_URL: 'postgres://postgres:' + password + '@' + stdout.trim() + '/postgres',
    RELAY_LOCAL_IDENTITY_FIXTURE: '1', RELAY_PUBLIC_URL: origin, HOSTNAME: '127.0.0.1', PORT: String(port),
    RELAY_QUEUE_SECRET: secret(), RELAY_BACKUP_SIGNING_KEY: secret(),
    RELAY_RECOVERY_SECRET: secret(), JOB_TICK_SECRET: secret(),
  };
  for (let i = 0; i < 40; i++) {
    try { await docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break; }
    catch { await delay(500); }
  }
  await exec(process.execPath, ['scripts/migrate.mjs'], { env });
  await exec(process.execPath, ['scripts/seed-template.mjs'], { env: { ...env, DEMO_PASSWORD: password } });
  server = spawn(process.execPath, ['.next/standalone/server.js'], { env, stdio: 'inherit' });
  await waitReady(origin, () => server.exitCode !== null);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
  const login = await page.request.post(origin + '/api/auth/sign-in', {
    headers: { origin }, data: { email: people[0].email, password },
  });
  assert.equal(login.status(), 200);
  await page.clock.setFixedTime(new Date('2026-12-19T09:00:00Z'));
  const captures = new Map();
  for (const [route, heading, content, name] of [
    ['/', 'Work clearly. Resolve reliably.', 'Avery Chen', 'cover'],
    ['/tickets', 'Tickets', ticketData[0].subject, 'tickets'],
    ['/assets', 'Assets and services', 'Studio laptop', 'assets'],
    ['/knowledge', 'Knowledge', 'Connect to studio Wi-Fi', 'knowledge'],
  ]) {
    await page.goto(origin + route);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    if (name === 'knowledge') await page.getByRole('button', { name: 'published', exact: true }).click();
    await page.getByText(content).first().waitFor();
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('input[type=password]:visible').count(), 0);
    assert.ok(!(await page.locator('body').innerText()).includes(password));
    const png = await page.screenshot({ animations: 'disabled', fullPage: true, caret: 'hide' });
    assert.equal(png.readUInt32BE(16), 1500);
    assert.ok(png.readUInt32BE(20) >= 1000);
    captures.set(name, png);
  }
  assert.equal(new Set([...captures.values()].map(png => png.toString('base64'))).size, 4);
  await mkdir('.neander/screenshots', { recursive: true });
  for (const [name, png] of captures) await writeFile('.neander/screenshots/' + name + '.png', png);
} finally {
  await browser?.close();
  if (server?.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  await docker('rm', '--force', container);
}
