import { jsonBody, text } from '../../../../lib/auth/http.ts';
import { peopleContext } from '../../../../lib/people/http.ts';
import { sendInvitation } from '../../../../lib/people/workflows.ts';
import { errorStatus, enumValue } from '../../../../lib/validation.ts';
import { ROLES } from '../../../../lib/auth/authorization.ts';
import { managedMailConfigured } from '../../../../lib/mail/managed.ts';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const c = await peopleContext(request); if ('error' in c) return c.error;
  const body = await jsonBody(request); if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try {
    const invitation = await sendInvitation(c.companyId, c.current.user.id, c.current.membership.role, text(body.email), enumValue(body.role, ROLES));
    return Response.json({ invitation, mailConfigured: managedMailConfigured() }, { status: 201 });
  }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to invite' }, { status: errorStatus(error, 400) }); }
}
