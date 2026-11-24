import { sessionToken } from '../../../../lib/auth/http.ts'; import { getSession } from '../../../../lib/auth/service.ts'; import { exportTickets } from '../../../../lib/reports/service.ts';
export async function GET(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const s=companyId&&await getSession(await sessionToken(req),companyId);if(!s||!companyId)return Response.json({error:'Unauthorized'},{status:401});try{const out=await exportTickets(companyId,s.user.id,s.membership.role);return new Response(out.content,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="relay-tickets.csv"'}})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:403})}}

export const dynamic = 'force-dynamic';
