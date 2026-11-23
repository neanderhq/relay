import { sessionToken } from '../../../lib/auth/http';
import { getSession } from '../../../lib/auth/service';
export async function GET(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId') || undefined; const current = await getSession(await sessionToken(), companyId); return current ? Response.json({ user: current.publicUser }) : Response.json({ error: 'Unauthorized' }, { status: 401 }); }

export const dynamic = 'force-dynamic';
