import { jsonBody, sessionToken } from '../../../lib/auth/http.ts';
import { getSession } from '../../../lib/auth/service.ts';
import { listJobs, retryJob } from '../../../lib/jobs/worker.ts';
import { errorStatus } from '../../../lib/validation.ts';

export async function GET(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(), companyId);
  if (!session || !companyId || !['admin', 'it_manager'].includes(session.membership.role)) return Response.json({ error: 'Unauthorized' }, { status: 403 });
  return Response.json({ jobs: await listJobs(companyId) });
}
export async function POST(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(), companyId);
  const body = await jsonBody(request);
  if (!session || !companyId || !['admin', 'it_manager'].includes(session.membership.role)) return Response.json({ error: 'Unauthorized' }, { status: 403 });
  if (!body || typeof body.jobId !== 'string') return Response.json({ error: 'jobId is required' }, { status: 400 });
  try { return Response.json(await retryJob(companyId, body.jobId)); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to retry job' }, { status: errorStatus(error, 409) }); }
}

export const dynamic = 'force-dynamic';
