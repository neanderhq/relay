import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../../../db/client.ts';
import { memberships, users } from '../../../../db/schema.ts';
import { ticketContext } from '../../../../lib/tickets/http.ts';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const c = await ticketContext(request); if (!c || !['admin','it_manager','technician'].includes(c.role)) return Response.json({ error: 'Forbidden' }, { status: 403 });
  const people = await getDb().select({ id: users.id, name: users.name }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(memberships.companyId, c.companyId), eq(users.active, true), eq(memberships.active, true), inArray(memberships.role, ['admin','it_manager','technician','approver']))).orderBy(asc(users.name));
  return Response.json({ people });
}
