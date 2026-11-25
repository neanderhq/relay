import { ticketContext } from '../../../lib/tickets/http.ts';
import { searchHelp } from '../../../lib/tickets/queries.ts';
import { errorStatus } from '../../../lib/validation.ts';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const c = await ticketContext(request); if (!c) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try { return Response.json(await searchHelp(c.companyId, c.userId, c.role, new URL(request.url).searchParams.get('q') ?? '')); }
  catch (error) { return Response.json({ error: String(error) }, { status: errorStatus(error, 400) }); }
}
