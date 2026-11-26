import { ticketContext } from '../../../../lib/tickets/http.ts';
import { jsonBody, text } from '../../../../lib/auth/http.ts';
import { listViews, saveView } from '../../../../lib/tickets/queries.ts';
import { errorStatus, optionalStringRecord } from '../../../../lib/validation.ts';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) { const c = await ticketContext(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); return Response.json({ views: await listViews(c.companyId, c.userId) }); }
export async function POST(request: Request) {
  const c = await ticketContext(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 }); const body = await jsonBody(request);
  try { if (!body) throw new Error('Invalid JSON'); return Response.json({ view: await saveView(c.companyId, c.userId, text(body.name), optionalStringRecord(body.filters) ?? {}) }); }
  catch (error) { return Response.json({ error: String(error) }, { status: errorStatus(error, 400) }); }
}
