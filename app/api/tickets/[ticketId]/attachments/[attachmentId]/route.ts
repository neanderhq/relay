import { sessionToken } from '../../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../../lib/auth/service.ts';
import { readAttachment } from '../../../../../../lib/tickets/service.ts';
import { errorStatus } from '../../../../../../lib/validation.ts';
export async function GET(request: Request, { params }: { params: Promise<{ ticketId: string; attachmentId: string }> }) {
  const companyId = new URL(request.url).searchParams.get('companyId'); const current = companyId ? await getSession(await sessionToken(request), companyId) : null; if (!companyId || !current) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const { ticketId, attachmentId } = await params;
  try {
    const { attachment, content, sha256 } = await readAttachment(companyId, current.user.id, current.membership.role, ticketId, attachmentId);
    return new Response(new Uint8Array(content), { headers: { 'Content-Type': attachment.contentType, 'Content-Length': String(content.byteLength), 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', Digest: `sha-256=${Buffer.from(sha256, 'hex').toString('base64')}` } });
  } catch (error) { const message = error instanceof Error ? error.message : 'Unable to load attachment'; return Response.json({ error: message }, { status: errorStatus(error, 500) }); }
}

export const dynamic = 'force-dynamic';
