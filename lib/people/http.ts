import { sessionToken } from '../auth/http.ts';
import { getSession } from '../auth/service.ts';
import { canManageRole, type DirectoryResource } from './service.ts';

export async function peopleContext(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  if (!companyId) return { error: Response.json({ error: 'companyId is required' }, { status: 400 }) } as const;
  const current = await getSession(await sessionToken(request), companyId);
  if (!current || !canManageRole(current.membership.role, 'requester')) return { error: Response.json({ error: 'Forbidden' }, { status: 403 }) } as const;
  return { companyId, current } as const;
}

export function resource(value: unknown): DirectoryResource | null {
  return value === 'departments' || value === 'sites' || value === 'groups' ? value : null;
}
