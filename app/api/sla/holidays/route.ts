import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { createHoliday, listHolidays } from '../../../../lib/sla/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); const policyId = new URL(request.url).searchParams.get('policyId'); if (!c || !policyId) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ holidays: await listHolidays(c.companyId, c.current.membership.role, policyId) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load holidays' }, { status: errorStatus(error) }); } }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const [holiday] = await createHoliday(c.companyId, c.current.membership.role, { policyId: text(body.policyId), holidayDate: text(body.holidayDate), name: text(body.name) }); return Response.json({ holiday }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create holiday' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
