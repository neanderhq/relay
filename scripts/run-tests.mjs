// The private verifier's database is reserved for the real template lifecycle.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { startAuthEmulator } from '../tests/publisher-fixture.mjs';
const raw = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL || process.env.TEST_DATABASE_URL;
if (!raw) throw new Error('Set TEST_DATABASE_URL to a disposable loopback PostgreSQL service. Integration coverage never silently skips.');
const base = new URL(raw);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.search || base.hash) throw new Error('Use a disposable loopback PostgreSQL service without connection overrides.');
const name = 'relay_test_template_' + randomBytes(6).toString('hex');
const adminUrl = new URL(base); adminUrl.pathname = '/postgres';
const target = new URL(base); target.pathname = '/' + name;
const admin = new Pool({ connectionString: adminUrl.href });
const env = { ...process.env, DATABASE_URL: target.href, RELAY_PUBLIC_URL: 'http://localhost:3000', NEANDER_EMAIL_INBOUND_ADDRESS: 'support@relay.test', NEANDER_EMAIL_API_URL: '' };
let auth;
function run(args) { const result = spawnSync('pnpm', args, { env, stdio: 'inherit' }); if (result.status !== 0) throw new Error('Relay checks failed: ' + args.join(' ')); }
try {
  await admin.query(`CREATE DATABASE "${name}"`);
  run(['exec', 'playwright', 'install', '--with-deps', 'chromium']);
  run(['db:migrate']);
  run(['test:unit']);
  auth = await startAuthEmulator();
  env.RELAY_IDENTITY_TEST_EMULATOR_HOST = auth.endpoint;
  run(['test:integration']);
} finally {
  await auth?.close();
  try { await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { await admin.end(); }
}
