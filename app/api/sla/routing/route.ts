import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { createRoutingRule, listRoutingRules } from '../../../../lib/sla/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
import type { TicketPriority } from '../../../../lib/tickets/service.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ rules: await listRoutingRules(c.companyId, c.current.membership.role) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load routing rules' }, { status: errorStatus(error) }); } }
export async function POST(request: Request) {
  const session = await context(request);
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const role = session.current.membership.role;
  if (role !== 'admin' && role !== 'it_manager') return Response.json({ error: 'Only managers may manage routing rules' }, { status: 403 });
  const body = await jsonBody(request);
  if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  const priority = text(body.priority);
  try {
    const rule = await createRoutingRule(session.companyId, role, {
      name: text(body.name),
      priority: ['p1', 'p2', 'p3', 'p4'].includes(priority) ? priority as TicketPriority : null,
      targetGroupId: text(body.targetGroupId) || null,
      targetAssigneeId: text(body.targetAssigneeId) || null,
      sortOrder: Number.isInteger(body.sortOrder) ? Number(body.sortOrder) : 0,
    });
    return Response.json({ rule }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Unable to create routing rule' }, { status: errorStatus(error) });
  }
}

export const dynamic = 'force-dynamic';
