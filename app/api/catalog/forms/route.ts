import { jsonBody, text, sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { listCatalogForms, setCatalogOwner } from '../../../../lib/catalog/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
export async function GET(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return Response.json({ error: 'Company is required' }, { status: 400 }); const current = await getSession(await sessionToken(), companyId); if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ forms: await listCatalogForms(companyId) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to list forms' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId'); const current = companyId ? await getSession(await sessionToken(), companyId) : null;
  if (!companyId || !current) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try { return Response.json({ form: await setCatalogOwner(companyId, current.membership.role, text(body.formId), text(body.ownerId)) }); }
  catch (error) { return Response.json({ error: String(error) }, { status: errorStatus(error, 400) }); }
}
