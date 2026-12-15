import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { freePort } from '../scripts/test-server.mjs';

export const project = 'demo-relay-managed-identity';
const require = createRequire(import.meta.url);

export async function startAuthEmulator() {
  const directory = await mkdtemp(join(tmpdir(), 'relay-auth-'));
  const [auth, hub, logging] = await Promise.all([freePort(), freePort(), freePort()]);
  const host = '127.0.0.1';
  const config = join(directory, 'firebase.json');
  await writeFile(config, JSON.stringify({ emulators: {
    auth: { host, port: auth }, hub: { host, port: hub }, logging: { host, port: logging }, ui: { enabled: false },
  } }));
  const path = join(directory, 'firebase.log');
  const log = await open(path, 'wx+', 0o600);
  const processHandle = spawn(process.execPath, [require.resolve('firebase-tools/lib/bin/firebase.js'), 'emulators:start',
    '--only', 'auth', '--project', project, '--config', config], {
    cwd: directory, stdio: ['ignore', log.fd, log.fd], env: { ...process.env, CI: 'true', FIREBASE_CLI_DISABLE_UPDATE_CHECK: 'true' },
  });
  const close = async () => {
    if (processHandle.exitCode === null) { processHandle.kill('SIGINT'); await once(processHandle, 'exit'); }
    await log.close();
    await rm(directory, { recursive: true, force: true });
  };
  const endpoint = `${host}:${auth}`;
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (processHandle.exitCode !== null) break;
      try {
        if ((await fetch(`http://${endpoint}/emulator/v1/projects/${project}/config`)).ok) return { endpoint, close };
      } catch {}
      await wait(250);
    }
    const { size } = await log.stat();
    const tail = Buffer.alloc(Math.min(size,1500));
    const { bytesRead } = await log.read(tail,0,tail.length,size-tail.length);
    throw new Error('The official Firebase Auth emulator did not start: ' + tail.toString('utf8',0,bytesRead));
  } catch (error) { await close(); throw error; }
}

export async function publisherFixture(email, beforeResponse) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/cloud/auth/first-publisher') { response.writeHead(404).end(); return; }
    await beforeResponse?.();
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ email }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/cloud/auth/first-publisher`, close: () => server.close() };
}

export async function publisherLink(email) {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const tenant = process.env.NEANDER_AUTH_TENANT_ID;
  const response = await fetch(`http://${host}/emulator/v1/projects/${project}/tenants/${tenant}/oobCodes`);
  assert.equal(response.status, 200);
  const { oobCodes } = await response.json();
  return oobCodes.findLast(link => link.email === email && link.requestType === 'EMAIL_SIGNIN');
}
