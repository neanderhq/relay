import { sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { backupCompany } from '../../../../lib/recovery/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';
export async function POST(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const s=companyId&&await getSession(await sessionToken(req),companyId);if(!s||!companyId||s.membership.role!=='admin')return Response.json({error:'Unauthorized'},{status:403});try{const backup=await backupCompany(companyId,s.user.id,s.membership.role);return Response.json(backup,{headers:{'content-disposition':'attachment; filename="relay-backup.json"'}})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable to create backup'},{status:errorStatus(e, 500)})}}

export const dynamic = 'force-dynamic';
