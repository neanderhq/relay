import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

// Isolated test encryption key; never used by the app or a provider.
process.env.RELAY_QUEUE_SECRET ??= 'isolated-integration-test-queue-secret-32-characters';
process.env.NEANDER_EMAIL_INBOUND_ADDRESS ??= 'support@relay.test';

export function requireDatabaseUrl() {
  if (!process.env.DATABASE_URL?.trim()) throw new Error('DATABASE_URL is required for database integration tests; use a fresh migrated test database');
  return process.env.DATABASE_URL;
}

export async function fixture(t) {
  requireDatabaseUrl();
  const sql = postgres(requireDatabaseUrl(), { prepare: false });
  const suffix = randomUUID();
  const companyIds = [];
  const userIds = [];
  t.after(async () => {
    try {
      for (const id of companyIds) await sql`delete from companies where id = ${id}`;
      for (const id of userIds) await sql`delete from users where id = ${id}`;
    } finally { await sql.end({ timeout: 5 }); }
  });
  const [company] = await sql`insert into companies (name, slug) values ('CI company', ${suffix}) returning id`;
  companyIds.push(company.id);
  const [other] = await sql`insert into companies (name, slug) values ('Other CI company', ${suffix + '-other'}) returning id`;
  companyIds.push(other.id);
  const [user] = await sql`insert into users (email, name, password_hash) values (${suffix + '@example.test'}, 'CI manager', 'unused-test-hash') returning id`;
  userIds.push(user.id);
  await sql`insert into memberships (company_id, user_id, role) values (${company.id}, ${user.id}, 'it_manager')`;
  const [requester] = await sql`insert into users (email, name, password_hash) values (${suffix + '-requester@example.test'}, 'CI requester', 'unused-test-hash') returning id`;
  userIds.push(requester.id);
  await sql`insert into memberships (company_id, user_id, role) values (${company.id}, ${requester.id}, 'requester')`;
  const addUser = async (role, companyId = company.id, name = `CI ${role}`) => {
    const [row] = await sql`insert into users (email, name, password_hash) values (${`${suffix}-${randomUUID()}@example.test`}, ${name}, 'unused-test-hash') returning id, email`;
    userIds.push(row.id);
    await sql`insert into memberships (company_id, user_id, role) values (${companyId}, ${row.id}, ${role})`;
    return row;
  };
  return { trackUser: (id) => userIds.push(id), trackCompany: (id) => companyIds.push(id), requesterId: requester.id, sql, companyId: company.id, otherCompanyId: other.id, userId: user.id, addUser };
}
