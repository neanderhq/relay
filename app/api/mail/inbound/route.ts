import { jsonBody, text } from '../../../../lib/auth/http.ts';
import { inboundAuthStatus, ingestInbound, resolveInboundCompany } from '../../../../lib/mail/service.ts';
import { errorStatus, optionalStringRecord } from '../../../../lib/validation.ts';

export async function POST(req: Request) {
  const denied = inboundAuthStatus(req.headers.get('authorization'), process.env.MAIL_INGEST_TOKEN);
  if (denied === 503) return Response.json({ error: 'Inbound mail is not configured' }, { status: 503 });
  if (denied) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await jsonBody(req);
  if (!body) return Response.json({ error: 'JSON is required' }, { status: 400 });
  try {
    const recipients = typeof body.to === 'string' ? [body.to] : Array.isArray(body.to) ? body.to.filter((value): value is string => typeof value === 'string') : [];
    if (!recipients.length) throw new Error('A valid inbound recipient is required');
    const resolved = new Set<string>();
    for (const recipient of recipients) {
      try { resolved.add(await resolveInboundCompany(recipient)); } catch { /* Ignore unrelated or malformed recipient entries. */ }
    }
    if (resolved.size !== 1) throw new Error(resolved.size ? 'Inbound recipients resolve to multiple companies' : 'Unknown inbound company address');
    const [companyId] = resolved;
    const result = await ingestInbound(companyId, {
      messageId: text(body.messageId), sender: text(body.from), subject: text(body.subject), body: text(body.text),
      inReplyTo: text(body.inReplyTo), references: text(body.references), headers: optionalStringRecord(body.headers),
    });
    return Response.json(result);
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to ingest message' }, { status: errorStatus(error, 400) }); }
}

export const dynamic = 'force-dynamic';
