import { jsonBody, text } from '../../../lib/auth/http.ts';
import { peopleContext } from '../../../lib/people/http.ts';
import { createPerson, createResource, listPeople, validateEmployeeCsv } from '../../../lib/people/service.ts';

export async function GET(request: Request) {
  const context = await peopleContext(request);
  if ('error' in context) return context.error;
  return Response.json(await listPeople(context.companyId));
}

export async function POST(request: Request) {
  const context = await peopleContext(request);
  if ('error' in context) return context.error;
  const body = await jsonBody(request);
  if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try {
    if (body.type === 'import') return Response.json({ rows: validateEmployeeCsv(text(body.csv)), persisted: false }, { status: 200 });
    if (body.type === 'department' || body.type === 'site' || body.type === 'group') return Response.json(await createResource(context.companyId, context.current.user.id, body.type === 'department' ? 'departments' : body.type === 'site' ? 'sites' : 'groups', text(body.name)), { status: 201 });
    const person = await createPerson(context.companyId, context.current.user.id, context.current.membership.role, { email: text(body.email), name: text(body.name), password: text(body.password), role: text(body.role) as never, departmentId: text(body.departmentId) || undefined, siteId: text(body.siteId) || undefined, groupId: text(body.groupId) || undefined });
    return Response.json({ person }, { status: 201 });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to create record' }, { status: 400 }); }
}

export const dynamic = 'force-dynamic';
