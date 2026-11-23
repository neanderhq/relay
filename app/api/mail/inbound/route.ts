import { jsonBody, text } from '../../../../lib/auth/http.ts'; import { ingestInbound } from '../../../../lib/mail/service.ts';
import { optionalStringRecord } from '../../../../lib/validation.ts';
export async function POST(req:Request){if(process.env.MAIL_INGEST_TOKEN && req.headers.get('authorization')!==`Bearer ${process.env.MAIL_INGEST_TOKEN}`)return Response.json({error:'Unauthorized'},{status:401});const companyId=new URL(req.url).searchParams.get('companyId');const b=await jsonBody(req);if(!companyId||!b)return Response.json({error:'companyId and JSON are required'},{status:400});try{return Response.json(await ingestInbound(companyId,{ messageId: text(b.messageId), sender: text(b.sender), subject: text(b.subject), body: text(b.body), headers: optionalStringRecord(b.headers) }))}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:400})}}

export const dynamic = 'force-dynamic';
