import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { createPolicy, listPolicies } from '../../../../lib/sla/service.ts';
import type { SlaTargets, WorkingHours } from '../../../../lib/sla/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';

async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ policies: await listPolicies(c.companyId, c.current.membership.role) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load policies' }, { status: errorStatus(error) }); } }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const [policy] = await createPolicy(c.companyId, c.current.membership.role, { name: text(body.name), timezone: text(body.timezone), targets: body.targets as SlaTargets | undefined, workingHours: body.workingHours as WorkingHours | undefined, allowedPauseStatuses: Array.isArray(body.allowedPauseStatuses) ? body.allowedPauseStatuses.filter((v): v is string => typeof v === 'string') : undefined }); return Response.json({ policy }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create policy' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
