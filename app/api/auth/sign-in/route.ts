import { jsonBody, setSessionCookie, text } from '../../../../lib/auth/http.ts';
import { signIn } from '../../../../lib/auth/service.ts';
export async function POST(request: Request) {
  const body = await jsonBody(request); const result = body ? await signIn(text(body.email), text(body.password)) : null;
  if (!result) return Response.json({ error: 'Invalid credentials' }, { status: 401 });
  const response = Response.json({ user: result.user }); setSessionCookie(response, result.token); return response;
}

export const dynamic = 'force-dynamic';
