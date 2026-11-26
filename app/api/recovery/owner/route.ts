import { eq } from 'drizzle-orm';
import { getDb } from '../../../../db/client.ts';
import { companies, peopleAudit } from '../../../../db/schema.ts';
import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { deniedStatus, getSession } from '../../../../lib/auth/service.ts';

export async function POST(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const token = await sessionToken(request);
  const session = companyId && await getSession(token, companyId);
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: await deniedStatus(token) });
  if (session.membership.role !== 'admin') return Response.json({ error: 'Unauthorized' }, { status: 403 });
  const body = await jsonBody(request);
  const email = text(body?.ownerEmail).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ error: 'A valid owner email is required' }, { status: 400 });
  const db = getDb();
  const [company] = await db.update(companies).set({ ownerEmail: email }).where(eq(companies.id, companyId!)).returning({ id: companies.id });
  if (!company) return Response.json({ error: 'Company was not found' }, { status: 404 });
  await db.insert(peopleAudit).values({ companyId: company.id, actorUserId: session.user.id, action: 'recovery.owner_email_updated', details: { email } });
  return Response.json({ ok: true });
}

export async function GET(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const token = await sessionToken(request);
  const session = companyId && await getSession(token, companyId);
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: await deniedStatus(token) });
  if (session.membership.role !== 'admin') return Response.json({ error: 'Unauthorized' }, { status: 403 });
  const [company] = await getDb().select({ ownerEmail: companies.ownerEmail }).from(companies).where(eq(companies.id, companyId!));
  if (!company) return Response.json({ error: 'Company was not found' }, { status: 404 });
  return Response.json({ ownerEmail: company.ownerEmail });
}

export const dynamic = 'force-dynamic';
