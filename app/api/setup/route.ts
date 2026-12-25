import { jsonBody, rejectNonJson, setSessionCookie, text } from '../../../lib/auth/http.ts';
import { identityErrorResponse } from '../../../lib/auth/managed-identity.ts';
import { createFirstCompany, setupIsOpen, SetupInputError } from '../../../lib/auth/setup.ts';
import { PublisherSetupError, requestPublisherLink } from '../../../lib/auth/publisher.ts';
import { publicOrigin } from '../../../lib/jobs/queue.ts';

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin || origin !== publicOrigin()) return Response.json({ error: 'Request must come from this site' }, { status: 403 });
  const rejection = rejectNonJson(request);
  if (rejection) return rejection;
  const body = await jsonBody(request);
  if (!body) return Response.json({ error: 'Check the setup form and try again.' }, { status: 400 });
  try {
    const email = text(body.email).trim().toLowerCase();
    if (body.action === 'send-link') {
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SetupInputError('Enter a valid email address');
      if (!(await setupIsOpen())) return Response.json({ error: 'Neander IT Service Desk has already been set up' }, { status: 409 });
      await requestPublisherLink(email, origin);
      return Response.json({ sent: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const result = await createFirstCompany({ companyName: text(body.companyName), timezone: text(body.timezone), adminName: text(body.adminName), email, password: text(body.password), code: text(body.code) });
    if (!result) return Response.json({ error: 'Neander IT Service Desk has already been set up' }, { status: 409 });
    const response = Response.json({ company: { id: result.company.id, name: result.company.name }, user: { id: result.user.id, email: result.user.email, name: result.user.name } });
    setSessionCookie(response, result.token);
    return response;
  } catch (error) {
    if (error instanceof PublisherSetupError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SetupInputError) return Response.json({ error: error.message }, { status: 400 });
    const response = identityErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export const dynamic = 'force-dynamic';
