import { jsonBody, sessionToken, text } from '../../../lib/auth/http.ts';
import { getSession } from '../../../lib/auth/service.ts';
import { createCatalogRequest, listCatalogRequests, type CatalogItemType } from '../../../lib/catalog/service.ts';
import { errorStatus } from '../../../lib/validation.ts';

async function context(request: Request) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return null; const current = await getSession(await sessionToken(request), companyId); return current ? { companyId, current } : null; }
export async function GET(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); try { return Response.json({ requests: await listCatalogRequests(c.companyId, c.current.user.id, c.current.membership.role) }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to list catalog requests' }, { status: errorStatus(error, 400) }); } }
export async function POST(request: Request) { const c = await context(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); try { const created = await createCatalogRequest(c.companyId, c.current.user.id, c.current.membership.role, text(body.itemType) as CatalogItemType, body.formData); return Response.json({ request: created }, { status: 201 }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create catalog request' }, { status: errorStatus(error, 400) }); } }

export const dynamic = 'force-dynamic';
