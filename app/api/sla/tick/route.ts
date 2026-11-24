import { tickSla } from '../../../../lib/sla/service.ts';

export async function POST(request: Request) {
  const secret = process.env.JOB_TICK_SECRET;
  if (!secret || secret.length < 32 || request.headers.get('authorization') !== `Bearer ${secret}`) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try { return Response.json(await tickSla()); }
  catch { return Response.json({ error: 'Unable to process SLA tick' }, { status: 500 }); }
}

export const dynamic = 'force-dynamic';
