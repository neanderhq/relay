import { jsonBody, text } from '../../../../../lib/auth/http.ts';
import { resetPassword } from '../../../../../lib/auth/service.ts';
export async function POST(request: Request) { const body = await jsonBody(request); const ok = body ? await resetPassword(text(body.token), text(body.password)) : false; return ok ? Response.json({ ok: true }) : Response.json({ error: 'Invalid or expired token' }, { status: 400 }); }

export const dynamic = 'force-dynamic';
