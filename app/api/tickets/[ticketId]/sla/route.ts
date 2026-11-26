import { sessionToken } from '../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../lib/auth/service.ts';
import { getTicketSla } from '../../../../../lib/sla/service.ts';
import { errorStatus } from '../../../../../lib/validation.ts';
export async function GET(request: Request, { params }: { params: Promise<{ ticketId: string }> }) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const current = await getSession(await sessionToken(request), companyId); if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ sla: await getTicketSla(companyId, current.user.id, current.membership.role, (await params).ticketId) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to load SLA' }, { status: errorStatus(error) }); } }

export const dynamic = 'force-dynamic';
