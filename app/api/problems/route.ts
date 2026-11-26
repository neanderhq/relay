import { jsonBody, sessionToken, text } from '../../../lib/auth/http.ts';
import { getSession } from '../../../lib/auth/service.ts';
import { createProblem, listProblems } from '../../../lib/problems/service.ts';
import { errorStatus, optionalString } from '../../../lib/validation.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ problems: await listProblems(c.companyId, c.current.membership.role) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load problems' }, { status: errorStatus(error) }); } }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const problem = await createProblem(c.companyId, c.current.user.id, c.current.membership.role, { number: text(body.number), title: text(body.title), description: text(body.description), ownerId: optionalString(body.ownerId) }); return Response.json({ problem }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create problem' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
