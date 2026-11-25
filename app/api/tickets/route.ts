import { jsonBody, sessionToken, text } from '../../../lib/auth/http.ts';
import { getSession } from '../../../lib/auth/service.ts';
import { createTicket, type TicketType } from '../../../lib/tickets/service.ts';

import { queryTickets } from '../../../lib/tickets/queries.ts';
import { errorStatus } from '../../../lib/validation.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(request), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) {
  const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const p = new URL(request.url).searchParams;
  try { return Response.json(await queryTickets(c.companyId, c.current.user.id, c.current.membership.role, { status: p.get('status') || undefined, priority: p.get('priority') || undefined, assigneeId: p.get('assigneeId') || undefined, groupId: p.get('groupId') || undefined, q: p.get('q') || undefined, page: p.has('page') ? Number(p.get('page')) : undefined, pageSize: p.has('pageSize') ? Number(p.get('pageSize')) : undefined })); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to list' }, { status: errorStatus(error, 400) }); }
}
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const ticket = await createTicket(c.companyId, c.current.user.id, c.current.membership.role, { type: text(body.type) as TicketType, subject: text(body.subject), description: text(body.description), impact: Number(body.impact), urgency: Number(body.urgency), groupId: typeof body.groupId === 'string' ? body.groupId : null, assigneeId: typeof body.assigneeId === 'string' ? body.assigneeId : null }); return Response.json({ ticket }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create ticket' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
