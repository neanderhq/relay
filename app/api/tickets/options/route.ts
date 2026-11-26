import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { getDb } from '../../../../db/client.ts';
import { groups, memberships, users } from '../../../../db/schema.ts';
import { ticketContext } from '../../../../lib/tickets/http.ts';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const c = await ticketContext(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (!['admin','it_manager','technician'].includes(c.role)) return Response.json({ people: [], groups: [] });
  const [member] = await getDb().select().from(memberships).where(and(eq(memberships.companyId, c.companyId), eq(memberships.userId, c.userId)));
  const people = await getDb().select({ id: users.id, name: users.name }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(memberships.companyId, c.companyId), eq(memberships.active, true), eq(users.active, true), inArray(memberships.role, ['admin','it_manager','technician']))).orderBy(asc(users.name));
  const queues = await getDb().select({ id: groups.id, name: groups.name }).from(groups).where(and(eq(groups.companyId, c.companyId), eq(groups.active, true), c.role === 'technician' ? or(eq(groups.sensitive, false), member?.groupId ? eq(groups.id, member.groupId) : undefined) : undefined));
  return Response.json({ people, groups: queues });
}
