import { sessionToken } from '../../../lib/auth/http.ts'; import { getSession } from '../../../lib/auth/service.ts'; import { report } from '../../../lib/reports/service.ts';
export async function GET(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const s=companyId&&await getSession(await sessionToken(),companyId);if(!s||!companyId)return Response.json({error:'Unauthorized'},{status:401});try{return Response.json(await report(companyId,s.membership.role,s.user.id))}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:403})}}

export const dynamic = 'force-dynamic';
