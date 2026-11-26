import { jsonBody, sessionToken } from '../../../lib/auth/http.ts';
import { getSession } from '../../../lib/auth/service.ts';
import { createChange, createTemplate, listChangeTemplates, listChanges } from '../../../lib/changes/service.ts';
import { errorStatus } from '../../../lib/validation.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); return Response.json({ changes: await listChanges(c.companyId, c.current.user.id, c.current.membership.role), templates: await listChangeTemplates(c.companyId, c.current.membership.role) }); }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { if (body.kind === 'template') { const [template] = await createTemplate(c.companyId, c.current.membership.role, body); return Response.json({ template }, { status: 201 }); } const change = await createChange(c.companyId, c.current.user.id, c.current.membership.role, body); return Response.json({ change }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create change' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
