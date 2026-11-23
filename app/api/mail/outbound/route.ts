import { jsonBody, sessionToken, text } from '../../../../lib/auth/http.ts'; import { getSession } from '../../../../lib/auth/service.ts'; import { queueOutbound } from '../../../../lib/mail/service.ts';
import { optionalString } from '../../../../lib/validation.ts';
export async function POST(req:Request){const companyId=new URL(req.url).searchParams.get('companyId');const s=companyId&&await getSession(await sessionToken(),companyId);const b=await jsonBody(req);if(!s||!companyId||!b)return Response.json({error:'Unauthorized'},{status:401});try{return Response.json({email:await queueOutbound(companyId,{ toAddress: text(b.toAddress), subject: text(b.subject), body: text(b.body), ticketId: optionalString(b.ticketId), idempotencyKey: text(b.idempotencyKey) })},{status:201})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:400})}}

export const dynamic = 'force-dynamic';
