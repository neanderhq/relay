import { jsonBody, text } from '../../../../../lib/auth/http.ts';
import { identityErrorResponse } from '../../../../../lib/auth/managed-identity.ts';
import { resetPassword } from '../../../../../lib/auth/service.ts';

export async function POST(request: Request) {
  const body = await jsonBody(request);
  try {
    const ok = body ? await resetPassword(text(body.token), text(body.password)) : false;
    return ok ? Response.json({ ok: true }) : Response.json({ error: 'Invalid or expired token' }, { status: 400 });
  } catch (error) {
    const response = identityErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export const dynamic = 'force-dynamic';
