import { ticketContext } from '../../../../lib/tickets/http.ts';
import { jsonBody } from '../../../../lib/auth/http.ts';
import { bulkUpdateTickets } from '../../../../lib/tickets/queries.ts';
import { errorStatus } from '../../../../lib/validation.ts';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const c = await ticketContext(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request);
  try {
    if (!body || !Array.isArray(body.records) || !body.changes || typeof body.changes !== 'object') throw new Error('Records and changes are required');
    return Response.json({ results: await bulkUpdateTickets(c.companyId, c.userId, c.role, body.records, body.changes as Parameters<typeof bulkUpdateTickets>[4]) });
  } catch (error) { return Response.json({ error: String(error) }, { status: errorStatus(error, 400) }); }
}
