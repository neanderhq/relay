import { sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { listActiveDirectory } from '../../../../lib/people/service.ts';

export async function GET(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  if (!companyId) return Response.json({ error: 'companyId is required' }, { status: 400 });
  const current = await getSession(await sessionToken(request), companyId);
  if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json(await listActiveDirectory(companyId));
}

export const dynamic = 'force-dynamic';
