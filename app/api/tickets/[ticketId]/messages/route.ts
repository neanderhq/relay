import { jsonBody, sessionToken, text } from '../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../lib/auth/service.ts';
import { addMessage, type Visibility } from '../../../../../lib/tickets/service.ts';
import { errorStatus } from '../../../../../lib/validation.ts';
export async function POST(request: Request, { params }: { params: Promise<{ ticketId: string }> }) { const url = new URL(request.url); const companyId = url.searchParams.get('companyId'); const current = companyId ? await getSession(await sessionToken(request), companyId) : null; if (!companyId || !current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const message = await addMessage(companyId, current.user.id, current.membership.role, (await params).ticketId, text(body.body), (text(body.visibility) || 'public') as Visibility, text(body.idempotencyKey) || undefined); return Response.json({ message }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to add message' }, { status: errorStatus(error) }); } }

export const dynamic = 'force-dynamic';
