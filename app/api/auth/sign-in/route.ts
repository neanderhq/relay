import { jsonBody, rejectNonJson, setSessionCookie, text } from '../../../../lib/auth/http.ts';
import { identityErrorResponse } from '../../../../lib/auth/managed-identity.ts';
import { signIn } from '../../../../lib/auth/service.ts';

export async function POST(request: Request) {
  const rejection = rejectNonJson(request);
  if (rejection) return rejection;
  const body = await jsonBody(request);
  try {
    const result = body ? await signIn(text(body.email), text(body.password)) : null;
    if (!result) return Response.json({ error: 'Invalid credentials' }, { status: 401 });
    const response = Response.json({ user: result.user });
    setSessionCookie(response, result.token);
    return response;
  } catch (error) {
    const response = identityErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export const dynamic = 'force-dynamic';
