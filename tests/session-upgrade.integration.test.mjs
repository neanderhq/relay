import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

test('populated session migration preserves managed sessions only with clear provider state', async (t) => {
  const configuredDatabase = process.env.DATABASE_URL;
  assert.ok(configuredDatabase, 'Use a disposable PostgreSQL test database');
  const url = new URL(configuredDatabase);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  const database = 'relay_sessions_' + randomUUID().replaceAll('-', '');
  url.pathname = '/postgres';
  const admin = new pg.Pool({ connectionString: url.href });
  const previous = await mkdtemp(join(tmpdir(), 'relay-session-before-'));
  let pool, appPool;
  try {
    await admin.query(`CREATE DATABASE "${database}"`);
    url.pathname = '/' + database;
    pool = new pg.Pool({ connectionString: url.href });
    const migrations = resolve('drizzle');
    const journal = JSON.parse(await readFile(join(migrations, 'meta/_journal.json'), 'utf8'));
    const providerTime = journal.entries.findIndex(({ tag }) => tag.startsWith('0021_'));
    assert.ok(providerTime > 0);
    journal.entries = journal.entries.slice(0, providerTime);
    for (const { tag } of journal.entries) {
      await symlink(join(migrations, tag + '.sql'), join(previous, tag + '.sql'));
    }
    await mkdir(join(previous, 'meta'));
    await writeFile(join(previous, 'meta/_journal.json'), JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: previous });

    Object.assign(process.env, {
      DATABASE_URL: url.href, RELAY_PUBLIC_URL: 'http://localhost:3000',
      NEANDER_AUTH_PROJECT_ID: 'demo-relay-session-migration', NEANDER_AUTH_TENANT_ID: 'fixture-tenant',
      NEANDER_AUTH_API_KEY: 'fictional-fixture-key', NEANDER_AUTH_PROVIDERS: 'password',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    });
    const { tokenDigest } = await import('../lib/auth/crypto.ts');
    const { managedIdentity } = await import('../lib/auth/managed-identity.ts');
    const identity = managedIdentity();
    const uid = 'migrated-fixture';
    const email = 'migrated@example.test';
    const { rows: [company] } = await pool.query("insert into companies(name,slug) values('Session fixture','session-fixture') returning id");
    const { rows: [user] } = await pool.query(
      "insert into users(email,name,password_hash,managed_identity,password_changed_at) values($1,'Migrated fixture','managed',$2,now()-interval '2 minutes') returning id",
      [email, identity.realm + uid],
    );
    await pool.query("insert into memberships(user_id,company_id,role) values($1,$2,'admin')", [user.id, company.id]);
    const token = 'isolated-migrated-session-cookie';
    const enrolledAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 59_200);
    await pool.query("insert into sessions(user_id,token_hash,expires_at,created_at) values($1,$2,now()+interval '1 hour',now()-interval '30 seconds')",
      [user.id, tokenDigest(token)]);

    await migrate(drizzle(pool), { migrationsFolder: migrations });
    const { rows: [saved] } = await pool.query('select provider_authenticated_at,local_credential,legacy_managed_session,created_at from sessions where user_id=$1', [user.id]);
    assert.equal(saved.provider_authenticated_at, null);
    assert.equal(saved.local_credential, false);
    assert.equal(saved.legacy_managed_session, true);
    assert.ok(saved.created_at > enrolledAt);

    appPool = (await import('../db/client.ts')).getSql();
    const { GET } = await import('../app/api/people/route.ts');
    let tokensValidAfterTime;
    t.mock.method(identity.tenant, 'getUser', async id => {
      assert.equal(id, uid);
      return { uid, email, metadata: { creationTime: enrolledAt.toISOString() }, tokensValidAfterTime };
    });
    const protectedRequest = () => GET(new Request('http://localhost:3000/api/people?companyId=' + company.id, {
      headers: { cookie: 'relay_session=' + token },
    }));
    assert.equal((await protectedRequest()).status, 200);
    tokensValidAfterTime = new Date(Math.floor(enrolledAt.getTime() / 1000) * 1000 - 1_000).toISOString();
    assert.equal((await protectedRequest()).status, 200);
    tokensValidAfterTime = new Date(Math.floor(enrolledAt.getTime() / 1000) * 1000).toISOString();
    assert.equal((await protectedRequest()).status, 403);
    // A locally newer cookie still needs fresh provider proof after a recovery.
    tokensValidAfterTime = new Date(saved.created_at.getTime() - 1000).toISOString();
    assert.equal((await protectedRequest()).status, 403);
    tokensValidAfterTime = new Date().toISOString();
    assert.equal((await protectedRequest()).status, 403);
    tokensValidAfterTime = 'unavailable fixture time';
    assert.equal((await protectedRequest()).status, 403);
  } finally {
    process.env.DATABASE_URL = configuredDatabase;
    await appPool?.end();
    await pool?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
    await admin.end();
    await rm(previous, { force: true, recursive: true });
  }
});
