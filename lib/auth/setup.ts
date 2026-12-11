import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { companies, memberships, sessions, users, slaPolicies } from '../../db/schema.ts';
import { defaultTargets, defaultWorkingHours } from '../sla/service.ts';
import { assertPassword, newOpaqueToken, tokenDigest } from './crypto.ts';
import { initializePassword, lockIdentity, requireCurrentProviderAuthentication } from './managed-identity.ts';
import { setPublisherPassword } from './publisher.ts';

const normalizedEmail = (email: string) => email.trim().toLowerCase();
export class SetupInputError extends Error {}
const realCompany = sql`NOT EXISTS (
  SELECT 1 FROM people_audit a WHERE a.company_id=${companies.id} AND a.action='template.initialized'
    AND a.details @> '{"fictional":true,"template":"relay"}'::jsonb
)`;

export async function setupIsOpen() {
  return (await getDb().select({ id: companies.id }).from(companies).where(realCompany).limit(1)).length === 0;
}

export async function createFirstCompany(input: { companyName: string; timezone: string; adminName: string; email: string; password: string; code: string }) {
  const companyName = input.companyName.trim();
  const adminName = input.adminName.trim();
  const email = normalizedEmail(input.email);
  if (!companyName || companyName.length > 200) throw new SetupInputError('Company name must be 1-200 characters');
  if (!adminName || adminName.length > 200) throw new SetupInputError('Admin name must be 1-200 characters');
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SetupInputError('Enter a valid email address');
  if (!input.code || input.code.length > 2048) throw new SetupInputError('Open the sign-in link sent to your email');
  try { assertPassword(input.password); } catch (error) { throw new SetupInputError(error instanceof Error ? error.message : 'Password is invalid'); }
  try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }).format(); }
  catch { throw new SetupInputError('Choose a valid timezone'); }

  return getDb().transaction(async (tx) => {
    // Serialize first-run attempts so two app instances cannot both claim an empty database.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(731904221)`);
    if ((await tx.select({ id: companies.id }).from(companies).where(realCompany).limit(1)).length) return null;
    await lockIdentity(tx, email);
    const verified = await setPublisherPassword(email, input.password, input.code);
    const account = { email, name: adminName, managedIdentity: verified.managedIdentity };
    const { credentials, providerAuthenticatedAt } = await initializePassword(verified.identity, account, input.password, true);
    const createdAt = new Date();
    await requireCurrentProviderAuthentication(account, createdAt, providerAuthenticatedAt);
    const [company] = await tx.insert(companies).values({
      name: companyName,
      slug: `${companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'relay'}-${randomUUID().slice(0, 8)}`,
      timezone: input.timezone,
      ownerEmail: email,
    }).returning();
    await tx.insert(slaPolicies).values({ companyId: company.id, name: 'Business hours', timezone: input.timezone, targets: defaultTargets, workingHours: defaultWorkingHours, allowedPauseStatuses: ['pending'] });
    const [user] = await tx.insert(users).values({ email, name: adminName, ...credentials }).returning();
    await tx.insert(memberships).values({ userId: user.id, companyId: company.id, role: 'admin', active: true });
    const token = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(token), providerAuthenticatedAt, createdAt,
      localCredential: credentials.managedIdentity === null, expiresAt: new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000) });
    return { company, user, token };
  });
}
