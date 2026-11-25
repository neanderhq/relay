import { jsonBody, sessionToken, text } from '../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../lib/auth/service.ts';
import { errorStatus } from '../../../../../lib/validation.ts';
import { addTask, updateTask } from '../../../../../lib/tickets/service.ts';
export async function POST(request: Request, { params }: { params: Promise<{ ticketId: string }> }) { const url = new URL(request.url); const companyId = url.searchParams.get('companyId'); const current = companyId ? await getSession(await sessionToken(request), companyId) : null; if (!companyId || !current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const task = await addTask(companyId, current.user.id, current.membership.role, (await params).ticketId, text(body.title), typeof body.assigneeId === 'string' ? body.assigneeId : null, text(body.idempotencyKey) || undefined); return Response.json({ task }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to add task' }, { status: errorStatus(error) }); } }

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ ticketId: string }> }) {
  const companyId = new URL(request.url).searchParams.get('companyId'); const current = companyId ? await getSession(await sessionToken(request), companyId) : null;
  if (!companyId || !current) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try { return Response.json({ task: await updateTask(companyId, current.user.id, current.membership.role, (await params).ticketId, text(body.taskId), text(body.status) as 'completed') }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to update' }, { status: errorStatus(error) }); }
}
