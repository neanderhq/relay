import { getDb } from '../../../../db/client.ts';
import { routingRules } from '../../../../db/schema.ts';
import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { listRoutingRules } from '../../../../lib/sla/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
import type { TicketPriority } from '../../../../lib/tickets/service.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ rules: await listRoutingRules(c.companyId, c.current.membership.role) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load routing rules' }, { status: errorStatus(error) }); } }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); if (!['admin', 'it_manager'].includes(c.current.membership.role)) return Response.json({ error: 'Only managers may manage routing rules' }, { status: 403 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); const name = text(body.name); if (!name) return Response.json({ error: 'Rule name is required' }, { status: 400 }); try { const priorityValue = text(body.priority); const priority = ['p1', 'p2', 'p3', 'p4'].includes(priorityValue) ? priorityValue as TicketPriority : null; const [rule] = await getDb().insert(routingRules).values({ companyId: c.companyId, name, priority, targetGroupId: text(body.targetGroupId) || null, targetAssigneeId: text(body.targetAssigneeId) || null, sortOrder: Number.isInteger(body.sortOrder) ? Number(body.sortOrder) : 0 }).returning(); return Response.json({ rule }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create routing rule' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
