import { sessionToken } from '../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../lib/auth/service.ts';
import { exportAudit } from '../../../../../lib/reports/service.ts';

export async function GET(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(request), companyId);
  if (!companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (!session) return Response.json({ error: 'Forbidden' }, { status: 403 });
  try { const result=await exportAudit(companyId,session.user.id,session.membership.role);return new Response(result.content,{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="relay-audit.csv"'}}); }
  catch(error){return Response.json({error:error instanceof Error?error.message:'Unable to export audit events'},{status:403});}
}

export const dynamic = 'force-dynamic';
