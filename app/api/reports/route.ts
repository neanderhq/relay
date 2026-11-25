import { sessionToken } from '../../../lib/auth/http.ts'; import { deniedStatus, getSession } from '../../../lib/auth/service.ts'; import { report } from '../../../lib/reports/service.ts';
import { errorStatus } from '../../../lib/validation.ts';
export async function GET(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const token=await sessionToken(req);const s=companyId&&await getSession(token,companyId);if(!s||!companyId)return Response.json({error:'Unauthorized'},{status:await deniedStatus(token)});try{return Response.json(await report(companyId,s.membership.role,s.user.id))}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:errorStatus(e, 403)})}}

export const dynamic = 'force-dynamic';
