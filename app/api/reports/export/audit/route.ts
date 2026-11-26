import { sessionToken } from '../../../../../lib/auth/http.ts';
import { getSession } from '../../../../../lib/auth/service.ts';
import { exportAudit } from '../../../../../lib/reports/service.ts';
import { errorStatus } from '../../../../../lib/validation.ts';

export async function GET(request: Request) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  if (!companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const token = await sessionToken(request);
  const session = await getSession(token, companyId);
  if (!session) {
    const signedInSession = await getSession(token);
    return Response.json({ error: signedInSession ? 'Forbidden' : 'Unauthorized' }, { status: signedInSession ? 403 : 401 });
  }
  try { const result=await exportAudit(companyId,session.user.id,session.membership.role);return new Response(result.content,{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="relay-audit.csv"'}}); }
  catch(error){return Response.json({error:error instanceof Error?error.message:'Unable to export audit events'},{status:errorStatus(error, 403)});}
}

export const dynamic = 'force-dynamic';
