import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);

test('production imports create no database clients and use request-time configuration once', () => {
  const env = { ...process.env, NODE_ENV: 'production' };
  delete env.DATABASE_URL;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    const clientUrl = new URL('./db/client.ts', import.meta.url).href;
    globalThis.constructions = { pool: 0, database: 0 };
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (context.parentURL === clientUrl) {
          const mocks = {
            pg: 'class Pool { constructor(config) { globalThis.constructions.pool++; this.config = config; } } export default { Pool };',
            'drizzle-orm/node-postgres': 'export const drizzle = (client) => { globalThis.constructions.database++; return { $client: client }; };',
          };
          if (mocks[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier]), shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
    });
    const { getDb, getSql } = await import(clientUrl);
    for (const name of ['assets', 'auth', 'catalog', 'changes', 'knowledge', 'mail', 'people', 'problems', 'recovery', 'reports', 'sla', 'tickets']) {
      await import('./lib/' + name + '/service.ts');
    }
    assert.deepEqual(globalThis.constructions, { pool: 0, database: 0 });
    assert.throws(() => getDb(), { message: 'DATABASE_URL is required in production' });
    assert.throws(() => getSql(), { message: 'DATABASE_URL is required in production' });
    assert.deepEqual(globalThis.constructions, { pool: 0, database: 0 });
    process.env.DATABASE_URL = 'postgres://relay:relay@127.0.0.1:1/relay_lazy_regression';
    const database = getDb();
    assert.equal(database.$client.config.connectionString, process.env.DATABASE_URL);
    assert.equal(getDb(), database);
    assert.equal(getSql(), database.$client);
    assert.deepEqual(globalThis.constructions, { pool: 1, database: 1 });
  `], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('database API routes explicitly run dynamically while health remains database-free', () => {
  const routes = readdirSync(new URL('app/api/', root), { recursive: true }).filter((name) => name.endsWith('route.ts'));
  assert.ok(routes.includes('assets/[assetId]/route.ts'));
  for (const route of routes) {
    const source = readFileSync(new URL('app/api/' + route, root), 'utf8');
    if (route === 'health/route.ts') {
      assert.doesNotMatch(source, /db\/client|lib\//);
    } else {
      assert.match(source, /export const dynamic = 'force-dynamic';/, route);
    }
  }
});
