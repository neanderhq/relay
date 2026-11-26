import { tickSla } from '../../../../lib/sla/service.ts';
import { runJobs } from '../../../../lib/jobs/worker.ts';

export async function POST(request: Request) {
  const secret = process.env.JOB_TICK_SECRET;
  if (!secret || secret.length < 32 || request.headers.get('authorization') !== `Bearer ${secret}`) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try { return Response.json({ sla: await tickSla(), mail: await runJobs() }); }
  catch { return Response.json({ error: 'Unable to process jobs tick' }, { status: 500 }); }
}

export const dynamic = 'force-dynamic';
