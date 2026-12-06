import { setSessionCookie, text } from '../../../lib/auth/http.ts';
import { identityErrorResponse } from '../../../lib/auth/managed-identity.ts';
import { createFirstCompany, setupKeyMatches, SetupInputError } from '../../../lib/auth/setup.ts';
import { jsonBody } from '../../../lib/auth/http.ts';
import { publicOrigin } from '../../../lib/jobs/queue.ts';

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin || origin !== publicOrigin()) return Response.json({ error: 'Request must come from this site' }, { status: 403 });
  const configuredKey = process.env.COMPANY_SETUP_KEY;
  if (!configuredKey?.trim()) return Response.json({ error: 'Company setup is not configured' }, { status: 503 });
  const body = await jsonBody(request);
  if (!body || !setupKeyMatches(text(body.setupKey), configuredKey)) return Response.json({ error: 'Invalid setup key' }, { status: 403 });
  try {
    const result = await createFirstCompany({ companyName: text(body.companyName), timezone: text(body.timezone), adminName: text(body.adminName), email: text(body.email), password: text(body.password) });
    if (!result) return Response.json({ error: 'Relay has already been set up' }, { status: 409 });
    const response = Response.json({ company: { id: result.company.id, name: result.company.name }, user: { id: result.user.id, email: result.user.email, name: result.user.name } });
    setSessionCookie(response, result.token);
    return response;
  } catch (error) {
    if (error instanceof SetupInputError) return Response.json({ error: error.message }, { status: 400 });
    const response = identityErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export const dynamic = 'force-dynamic';
