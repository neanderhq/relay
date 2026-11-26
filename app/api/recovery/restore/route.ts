import { jsonBody, sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { restoreCompany } from '../../../../lib/recovery/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';

export async function POST(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(request), companyId);
  const body = await jsonBody(request);
  if (!session || !companyId || session.membership.role !== 'admin') return Response.json({ error: 'Unauthorized' }, { status: 403 });
  if (!body?.manifest || typeof body.checksum !== 'string') return Response.json({ error: 'A complete backup manifest is required' }, { status: 400 });
  if ((body as { manifest: { sourceCompanyId?: string } }).manifest.sourceCompanyId !== companyId) return Response.json({ error: 'Backup belongs to a different company' }, { status: 403 });
  try { return Response.json(await restoreCompany(body as never, companyId, session.user.id, session.membership.role), { status: 201 }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to restore backup' }, { status: errorStatus(error, 400) }); }
}

export const dynamic = 'force-dynamic';
