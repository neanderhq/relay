import { jsonBody, text } from '../../../../../lib/auth/http.ts';
import { requestRecovery } from '../../../../../lib/auth/service.ts';
export async function POST(request: Request) {
  const body = await jsonBody(request);
  if (body) {
    try { await requestRecovery(text(body.email)); }
    catch { console.error('Unable to queue password recovery'); }
  }
  return Response.json({ ok: true });
}

export const dynamic = 'force-dynamic';
