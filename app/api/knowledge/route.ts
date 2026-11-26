import { jsonBody, sessionToken } from '../../../lib/auth/http.ts'; import { getSession } from '../../../lib/auth/service.ts'; import { createArticle, listArticles } from '../../../lib/knowledge/service.ts';
import { errorStatus } from '../../../lib/validation.ts';
async function ctx(req:Request){const companyId=new URL(req.url).searchParams.get('companyId'); const s=companyId&&await getSession(await sessionToken(),companyId); return s&&companyId?{companyId,s}:null;}
export async function GET(req:Request){const c=await ctx(req);if(!c)return Response.json({error:'Unauthorized'},{status:401});try{return Response.json({articles:await listArticles(c.companyId,c.s.membership.role,new URL(req.url).searchParams.get('status')??undefined)})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:errorStatus(e, 400)})}}
export async function POST(req:Request){const c=await ctx(req);const b=await jsonBody(req);if(!c)return Response.json({error:'Unauthorized'},{status:401});if(!b)return Response.json({error:'Invalid JSON'},{status:400});try{return Response.json({article:await createArticle(c.companyId,c.s.user.id,c.s.membership.role,b)},{status:201})}catch(e){return Response.json({error:e instanceof Error?e.message:'Unable'},{status:errorStatus(e, 400)})}}

export const dynamic = 'force-dynamic';
