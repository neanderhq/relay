import { jsonBody } from '../../../../lib/auth/http.ts';
import { peopleContext } from '../../../../lib/people/http.ts';
import { updatePerson } from '../../../../lib/people/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';

export async function PATCH(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const context = await peopleContext(request);
  if ('error' in context) return context.error;
  const body = await jsonBody(request);
  if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try {
    const reassignTo = typeof body.reassignTo === 'string' ? body.reassignTo : undefined;
    const changes = body.reassignPending === true ? { reassignPending: true, reassignTo } : {
      reassignTo,
      managerId: body.managerId === null || typeof body.managerId === 'string' ? body.managerId : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      role: typeof body.role === 'string' ? body.role as never : undefined,
      active: typeof body.active === 'boolean' ? body.active : undefined,
      departmentId: body.departmentId === null || typeof body.departmentId === 'string' ? body.departmentId : undefined,
      siteId: body.siteId === null || typeof body.siteId === 'string' ? body.siteId : undefined,
      groupId: body.groupId === null || typeof body.groupId === 'string' ? body.groupId : undefined,
    };
    const person = await updatePerson(context.companyId, context.current.user.id, context.current.membership.role, (await params).userId, changes);
    return Response.json({ person });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to update record' }, { status: errorStatus(error) }); }
}

export const dynamic = 'force-dynamic';
