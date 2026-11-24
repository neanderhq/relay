import { getSession } from '../auth/service.ts';
import { sessionToken } from '../auth/http.ts';
export async function ticketContext(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const current = companyId ? await getSession(await sessionToken(request), companyId) : null;
  return companyId && current ? { companyId, userId: current.user.id, role: current.membership.role } : null;
}
