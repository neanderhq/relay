import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { queueStaffEmail } from '../../../../lib/mail/service.ts';
import { errorStatus, optionalString } from '../../../../lib/validation.ts';

export async function POST(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(), companyId);
  const body = await jsonBody(req);
  if (!session || !companyId || !body) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (!['admin', 'it_manager', 'technician'].includes(session.membership.role)) {
    return Response.json({ error: 'Only IT staff may send email' }, { status: 403 });
  }
  try {
    const email = await queueStaffEmail(companyId, session.user.id, session.membership.role, {
      ticketId: optionalString(body.ticketId), userId: optionalString(body.userId), subject: text(body.subject),
      body: text(body.body), idempotencyKey: text(body.idempotencyKey), reauthorizeLegacy: body.reauthorizeLegacy === true,
    });
    return Response.json({ email }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Unable' }, { status: errorStatus(error, 400) });
  }
}

export const dynamic = 'force-dynamic';
