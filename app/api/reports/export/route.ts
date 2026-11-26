import { sessionToken } from '../../../../lib/auth/http.ts'; import { deniedStatus, getSession } from '../../../../lib/auth/service.ts'; import { exportTickets } from '../../../../lib/reports/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
export async function GET(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const token=await sessionToken(req);const s=companyId&&await getSession(token,companyId);if(!s||!companyId)return Response.json({error:'Unauthorized'},{status:await deniedStatus(token)});try{const out=await exportTickets(companyId,s.user.id,s.membership.role);return new Response(out.content,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="relay-tickets.csv"'}})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:errorStatus(e, 403)})}}

export const dynamic = 'force-dynamic';
