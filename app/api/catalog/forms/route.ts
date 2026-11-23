import { sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { listCatalogForms } from '../../../../lib/catalog/service.ts';
export async function GET(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return Response.json({ error: 'Company is required' }, { status: 400 }); const current = await getSession(await sessionToken(), companyId); if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ forms: await listCatalogForms(companyId) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to list forms' }, { status: 400 }); } }

export const dynamic = 'force-dynamic';
