import { jsonBody, text } from '../../../../../lib/auth/http.ts';
import { requestBreakGlassRecovery, validRecoverySecret } from '../../../../../lib/auth/service.ts';

export async function POST(request: Request) {
  if (!process.env.RELAY_RECOVERY_SECRET || process.env.RELAY_RECOVERY_SECRET.length < 32) return Response.json({ error: 'Administrator recovery is not configured' }, { status: 503 });
  if (!validRecoverySecret(request.headers.get('authorization'), process.env.RELAY_RECOVERY_SECRET)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await jsonBody(request);
  if (!body || !text(body.companyId)) return Response.json({ error: 'companyId is required' }, { status: 400 });
  const requested = await requestBreakGlassRecovery(text(body.companyId));
  if (!requested) return Response.json({ error: 'No recoverable owner email is configured for this company' }, { status: 404 });
  return Response.json({ ok: true }, { status: 202 });
}

export const dynamic = 'force-dynamic';
