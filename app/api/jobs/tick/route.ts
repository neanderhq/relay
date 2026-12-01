import { timingSafeEqual } from 'node:crypto';
import { tickSla } from '../../../../lib/sla/service.ts';
import { runJobs } from '../../../../lib/jobs/worker.ts';
import { scheduleToken } from '../../../../lib/jobs/schedule.ts';

export async function POST(request: Request) {
  const secret = process.env.JOB_TICK_SECRET;
  const presented = Buffer.from(request.headers.get('authorization') ?? '');
  const matches = (value: string | null) => {
    if (!value) return false;
    const expected = Buffer.from(`Bearer ${value}`);
    return presented.length === expected.length && timingSafeEqual(presented, expected);
  };
  if (!secret || secret.length < 32 || !(matches(secret) || matches(scheduleToken()))) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try { return Response.json({ sla: await tickSla(), mail: await runJobs() }); }
  catch { return Response.json({ error: 'Unable to process jobs tick' }, { status: 500 }); }
}

export const dynamic = 'force-dynamic';
