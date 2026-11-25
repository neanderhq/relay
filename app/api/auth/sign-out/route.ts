import { clearSessionCookie, sessionToken } from '../../../../lib/auth/http.ts';
import { revokeSession } from '../../../../lib/auth/service.ts';
export async function POST() { await revokeSession(await sessionToken()); const response = Response.json({ ok: true }); clearSessionCookie(response); return response; }

export const dynamic = 'force-dynamic';
