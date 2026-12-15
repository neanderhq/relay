import { jsonBody, rejectNonJson, setSessionCookie, text } from '../../../../../lib/auth/http.ts';
import { identityErrorResponse } from '../../../../../lib/auth/managed-identity.ts';
import { acceptInvitation } from '../../../../../lib/auth/service.ts';
import { errorStatus } from '../../../../../lib/validation.ts';

export async function POST(request: Request) {
  const rejection = rejectNonJson(request);
  if (rejection) return rejection;
  const body = await jsonBody(request);
  try {
    const result = body ? await acceptInvitation(text(body.token), text(body.name), text(body.password)) : null;
    if (!result) return Response.json({ error: 'Invalid or expired invitation' }, { status: 400 });
    const response = Response.json({ companyId: result.companyId });
    setSessionCookie(response, result.token);
    return response;
  } catch (error) {
    return identityErrorResponse(error) ?? Response.json({ error: error instanceof Error ? error.message : 'Invalid invitation' }, { status: errorStatus(error, 400) });
  }
}

export const dynamic = 'force-dynamic';
