import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { transferAsset } from '../../../../lib/assets/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
export async function POST(request: Request, { params }: { params: Promise<{ assetId: string }> }) { const companyId = new URL(request.url).searchParams.get('companyId'); if (!companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const current = await getSession(await sessionToken(), companyId); if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 }); if (body.expectedCustodianId === undefined) return Response.json({ error: 'Expected custodian is required' }, { status: 400 }); try { const asset = await transferAsset(companyId, current.user.id, current.membership.role, (await params).assetId, text(body.toCustodianId) || null, text(body.expectedCustodianId) || null); return Response.json({ asset }); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to transfer asset' }, { status: errorStatus(error) }); } }

export const dynamic = 'force-dynamic';
