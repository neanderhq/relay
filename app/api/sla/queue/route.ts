import { sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { listSlaQueue } from '../../../../lib/sla/service.ts';
export async function GET(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const current = await getSession(await sessionToken(), companyId); if (!current || !['admin', 'it_manager', 'technician'].includes(current.membership.role)) return Response.json({ error: 'Unauthorized' }, { status: 401 }); return Response.json({ queue: await listSlaQueue(companyId, current.user.id, current.membership.role) }); }

export const dynamic = 'force-dynamic';
