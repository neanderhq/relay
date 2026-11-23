import { clearSessionCookie, sessionToken } from '../../../../lib/auth/http';
import { revokeSession } from '../../../../lib/auth/service';
export async function POST() { await revokeSession(await sessionToken()); const response = Response.json({ ok: true }); clearSessionCookie(response); return response; }

export const dynamic = 'force-dynamic';
