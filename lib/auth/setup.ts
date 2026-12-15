import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { companies, memberships, sessions, users, slaPolicies } from '../../db/schema.ts';
import { defaultTargets, defaultWorkingHours } from '../sla/service.ts';
import { assertPassword, newOpaqueToken, tokenDigest } from './crypto.ts';
import { initializePassword, lockIdentity } from './managed-identity.ts';
import { PublisherSetupError, setPublisherPassword, verifyPublisherClaim } from './publisher.ts';

const normalizedEmail = (email: string) => email.trim().toLowerCase();
export class SetupInputError extends Error {}
let claimInProgress = false;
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

  if (claimInProgress) throw new PublisherSetupError(409, 'Another setup request is in progress. Try again shortly.');
  claimInProgress = true;
  try {
    if (!(await setupIsOpen())) return null;
    const publisher = await verifyPublisherClaim(email, input.code);
    return await provisionCompany({ companyName, adminName, email, timezone: input.timezone, password: input.password }, publisher);
  } finally {
    claimInProgress = false;
  }
}

function provisionCompany(
  { companyName, adminName, email, timezone, password }: { companyName: string; adminName: string; email: string; timezone: string; password: string },
  publisher: Awaited<ReturnType<typeof verifyPublisherClaim>>,
) {
  return getDb().transaction(async (tx) => {
    // Serialize provisioning across instances without waiting on a competing transaction.
    const { rows: [lock] } = await tx.execute<{ acquired: boolean }>(sql`SELECT pg_try_advisory_xact_lock(731904221) AS acquired`);
    if (!lock?.acquired) throw new PublisherSetupError(409, 'Another setup request is finishing. If setup stays open, request a new sign-in link.');
    if ((await tx.select({ id: companies.id }).from(companies).where(realCompany).limit(1)).length) return null;
    await lockIdentity(tx, email);
    await setPublisherPassword(publisher, password);
    const credentials = await initializePassword(publisher.identity, { email, name: adminName, managedIdentity: publisher.managedIdentity }, password);
    const [company] = await tx.insert(companies).values({
      name: companyName,
      slug: `${companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'relay'}-${randomUUID().slice(0, 8)}`,
      timezone,
      ownerEmail: email,
    }).returning();
    await tx.insert(slaPolicies).values({ companyId: company.id, name: 'Business hours', timezone, targets: defaultTargets, workingHours: defaultWorkingHours, allowedPauseStatuses: ['pending'] });
    const [user] = await tx.insert(users).values({ email, name: adminName, ...credentials }).returning();
    await tx.insert(memberships).values({ userId: user.id, companyId: company.id, role: 'admin', active: true });
    const token = newOpaqueToken();
    await tx.insert(sessions).values({ userId: user.id, tokenHash: tokenDigest(token), createdAt: new Date(), expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) });
    return { company, user, token };
  });
}
