import { jsonBody, text } from '../../../../../lib/auth/http.ts';
import { requestRecovery } from '../../../../../lib/auth/service.ts';
export async function POST(request: Request) {
  const body = await jsonBody(request); await (body ? requestRecovery(text(body.email)) : Promise.resolve(null));
  // The response is intentionally identical for known and unknown addresses; a future mail provider delivers the opaque token.
  return Response.json({ ok: true });
}

export const dynamic = 'force-dynamic';
