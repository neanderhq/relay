// Exercise the actual image, PostgreSQL and HTTPS; no live provider is contacted.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtemp,readFile,writeFile,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium,request } from '@playwright/test';
import { Client } from 'pg';
import { companyId,people,ticketData,seedId } from './template-fixtures.mjs';
import { verifyRequesterIntake, verifyResolutionSummary, verifyServiceRequestAssignment } from '../.neander/certify-browser.mjs';
const exec=promisify(execFile);
async function json(response,status=200){assert.equal(response.status(),status,await response.text());return status>=400?undefined:response.json();}
async function main(){
 const image=process.env.NEANDER_TEMPLATE_IMAGE,database=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,password=process.env.DEMO_PASSWORD;
 assert.ok(image&&database&&password);assert.ok(['127.0.0.1','localhost'].includes(new URL(database).hostname),'Use a disposable loopback DB.');
 await exec('pnpm',['exec','playwright','install','--with-deps','chromium'],{timeout:300000,maxBuffer:4*1024*1024});
 const directory=await mkdtemp(join(tmpdir(),'relay-template-')),name='relay-template-'+randomUUID().slice(0,12),contexts=[];
 const db=new Client({connectionString:database});await db.connect();
 const hostPort=Number(new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN||'http://127.0.0.1:8080').port||8080);
 let port=hostPort,browser,proxy,mailApi,started=false;
 const inboxAddress='support@example.invalid', inbox=[], queued=new Map();
 async function ready(){if(process.platform!=='linux')port=Number((await exec('docker',['port',name,'8080/tcp'])).stdout.trim().split(':').at(-1));for(let n=0;n<120;n++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)return;}catch{}await delay(500);}throw new Error('Relay image did not become ready.');}
 async function seed(){await exec('pnpm',['db:seed:template'],{env:{...process.env,DATABASE_URL:database},timeout:120000});}
 try{
  const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:host.docker.internal'],{timeout:30000});
  // Transparent TLS terminator preserves the shipped secure session cookie.
  proxy=https.createServer({key:await readFile(key),cert:await readFile(cert)},(incoming,outgoing)=>{const forwarded=http.request({hostname:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers},response=>{outgoing.writeHead(response.statusCode||502,response.headers);response.pipe(outgoing);});forwarded.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end('Upstream unavailable');});incoming.pipe(forwarded);});
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve);});const origin=`https://127.0.0.1:${proxy.address().port}`;
  // The signed API fixture accepts only fictional recipients, on a test-only TLS endpoint.
  mailApi=https.createServer({key:await readFile(key),cert:await readFile(cert)},async (incoming,outgoing)=>{
    const send=(status,body)=>{outgoing.writeHead(status,{'content-type':'application/json'});outgoing.end(JSON.stringify(body));};
    const path=new URL(incoming.url,'https://fixture.invalid').pathname;
    if (!/^AWS4-HMAC-SHA256 Credential=fixture-mail-key\/\d{8}\/us-east-1\/execute-api\/aws4_request,/.test(incoming.headers.authorization ?? '')) return send(403,{});
    if (incoming.method==='GET' && path==='/v1/inbox') return send(200,{messages:inbox,cursor:null});
    if (incoming.method==='POST' && path==='/v1/send') {
      try {
        const chunks=[];
        for await (const chunk of incoming) chunks.push(chunk);
        const raw=Buffer.concat(chunks).toString(),body=JSON.parse(raw),id=incoming.headers['idempotency-key'];
        if (!id || !Array.isArray(body.to) || !body.to.every(address=>address.endsWith('@example.invalid'))) return send(400,{});
        if (queued.has(id)) return send(queued.get(id)===raw?200:409,{status:'queued'});
        queued.set(id,raw);
        return send(202,{status:'queued'});
      } catch { return send(400,{}); }
    }
    if (incoming.method==='GET' && path.startsWith('/v1/send/')) {
      const id=path.split('/').at(-1);
      return queued.has(id)?send(200,{status:'accepted',provider_message_id:'fixture-'+id}):send(404,{});
    }
    return send(404,{});
  });
  await new Promise((resolve,reject)=>{mailApi.once('error',reject);mailApi.listen(0,process.platform==='linux'?'127.0.0.1':'0.0.0.0',resolve);});
  const fixtureHost=process.platform==='linux'?'127.0.0.1':'host.docker.internal';
  const runtimeDatabase=new URL(database);if(process.platform==='darwin')runtimeDatabase.hostname='host.docker.internal';
  const keys=['RELAY_QUEUE_SECRET','RELAY_BACKUP_SIGNING_KEY','RELAY_RECOVERY_SECRET','JOB_TICK_SECRET'];for(const key of keys)assert.ok(process.env[key]?.length>=32,'Supply generated '+key);
  const bundle=join(directory,'environment');await writeFile(bundle,`DATABASE_URL=${runtimeDatabase.href}\nRELAY_PUBLIC_URL=${origin}\nNEANDER_EMAIL_INBOUND_ADDRESS=${inboxAddress}\nNEANDER_EMAIL_API_URL=https://${fixtureHost}:${mailApi.address().port}\nAWS_REGION=us-east-1\nAWS_ACCESS_KEY_ID=fixture-mail-key\nAWS_SECRET_ACCESS_KEY=fictional-runtime-signing-key\nNODE_EXTRA_CA_CERTS=/run/relay-fixture-ca.pem\nRELAY_LOCAL_IDENTITY_FIXTURE=1\n`+keys.map(key=>key+'='+process.env[key]+'\n').join(''),{mode:0o644});
  const networking=process.platform==='linux'?['--network','host','--env',`PORT=${hostPort}`]:['--publish','127.0.0.1::8080'];
  await exec('docker',['run','--detach','--name',name,'--mount',`type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,'--mount',`type=bind,src=${cert},dst=/run/relay-fixture-ca.pem,readonly`,...networking,image],{timeout:60000});started=true;await ready();
  assert.equal((await exec('docker',['exec',name,'id','-u'])).stdout.trim(),'1000');
  async function client(withOrigin=true){const context=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:withOrigin?{origin}:{}});contexts.push(context);return context;}
  const hashes=(await db.query('SELECT id,password_hash FROM users WHERE id=ANY($1::uuid[]) ORDER BY id',[people.map(p=>p.id)])).rows;assert.equal(hashes.length,6);await seed();assert.deepEqual((await db.query('SELECT id,password_hash FROM users WHERE id=ANY($1::uuid[]) ORDER BY id',[people.map(p=>p.id)])).rows,hashes);
  const anonymous=await client(),withoutOrigin=await client(false);await json(await anonymous.get('/api/me'),401);
  async function sessionRejected(response, status) {
    await json(response, status);
    assert.ok(!('set-cookie' in response.headers()), 'A rejected session request must not set a cookie');
  }
  const signin = { email: people[0].email, password };
  await sessionRejected(await anonymous.post('/api/auth/sign-in', { headers: { origin: 'https://sibling.apps.neander.ai' }, data: signin }), 403);
  await sessionRejected(await withoutOrigin.post('/api/auth/sign-in', { data: signin }), 403);
  for (const path of ['/api/auth/sign-in', '/api/setup', '/api/auth/invitations/accept']) {
    await sessionRejected(await anonymous.post(path, { headers: { 'content-type': 'text/plain' }, data: '{}' }), 415);
  }
  await json(await anonymous.get('/api/me'), 401);
  const clients=new Map();for(const p of people){const c=await client();await json(await c.post('/api/auth/sign-in',{data:{email:p.email,password}}));assert.equal((await json(await c.get('/api/me'))).user.role,p.role);clients.set(p.key,c);}
  const admin=clients.get('admin'),requester=clients.get('jordan'),manager=clients.get('manager'),approver=clients.get('approver');const query='?companyId='+companyId;
  assert.equal((await json(await admin.get('/api/tickets'+query))).total,6);assert.equal((await json(await requester.get('/api/tickets'+query))).total,3);
  await json(await admin.get('/api/tickets?companyId='+randomUUID()),401);
  const visible=await json(await requester.get('/api/tickets/'+ticketData[0].id+query));assert.ok(visible.messages.every(m=>m.visibility==='public'));
  await json(await requester.post('/api/people'+query,{data:{}}),403);
  await json(await admin.post('/api/tickets'+query,{headers:{origin:'https://sibling.apps.neander.ai',authorization:'Bearer arbitrary'},data:{}}),403);
  assert.equal((await json(await admin.get('/api/assets'+query))).assets.length,2);assert.equal((await json(await requester.get('/api/knowledge'+query))).articles.length,3);
  browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1500,height:1000},ignoreHTTPSErrors:true,storageState:await admin.storageState()});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);await page.getByRole('heading',{name:'Work clearly. Resolve reliably.',exact:true}).waitFor();await page.getByText('Avery Chen',{exact:true}).waitFor();
  const capture=process.env.RELAY_CAPTURE_DIRECTORY;if(capture){await mkdir(join(capture,'screenshots'),{recursive:true});await page.screenshot({path:join(capture,'thumbnail.png'),animations:'disabled',fullPage:true});}
  for(const [route,heading,content,file]of[['/tickets','Tickets',ticketData[0].subject,'tickets'],['/assets','Assets and services','Studio laptop','assets'],['/knowledge','Knowledge','Connect to studio Wi-Fi','knowledge']]){await page.goto(origin+route);await page.getByRole('heading',{name:heading,exact:true}).waitFor();if(route==='/knowledge')await page.getByRole('button',{name:'published',exact:true}).click();await page.getByText(content,{exact:false}).first().waitFor();if(capture)await page.screenshot({path:join(capture,'screenshots',file+'.png'),animations:'disabled',fullPage:true});}
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Mobile workspace must fit');assert.deepEqual(errors,[]);await context.close();
  const ticketContext = await browser.newContext({ ignoreHTTPSErrors: true, storageState: await requester.storageState() });
  const ticketPage = await ticketContext.newPage();
  const check = (name, passed) => assert.equal(passed, true, name);
  await verifyRequesterIntake(ticketPage, check, { origin });
  await verifyResolutionSummary(ticketPage, check, {
    origin, companyId, technician: { email: people.find((person) => person.key === 'technician').email, password },
  });
  await ticketContext.close();
  await browser.close();browser=undefined;
  const approvalPath='/api/catalog/'+seedId('catalog-request')+'/approvals'+query;
  await json(await manager.post(approvalPath,{data:{stage:'manager',decision:'approved',revision:1}}));await json(await approver.post(approvalPath,{data:{stage:'service_owner',decision:'approved',revision:2}}));
  assert.equal((await json(await admin.get('/api/catalog'+query))).requests[0].status,'approved');
  const messagePath='/api/tickets/'+ticketData[0].id+'/messages'+query;
  await json(await requester.post(messagePath,{data:{body:'Verified persistent template edit',visibility:'public',idempotencyKey:randomUUID()}}),201);
  for(const path of ['/api/jobs/tick','/api/auth/recovery/break-glass'])await json(await withoutOrigin.post(path,{headers:{authorization:'Bearer invalid'},data:{}}),401);
  await json(await withoutOrigin.post('/api/mail/inbound',{headers:{authorization:'Bearer invalid'},data:{}}),403);
  const receiptId=randomUUID().replaceAll('-','');
  inbox.push({receipt_id:receiptId,from:people[4].email,to:[inboxAddress],subject:'Fictional inbox service request',
    text:'Please check the meeting room display.',message_id:'<'+receiptId+'@example.invalid>',sender_authenticated:true,
    received_at:new Date().toISOString(),text_truncated:false,in_reply_to:'',references:'',headers:{}});
  const tick=async()=>json(await withoutOrigin.post('/api/jobs/tick',{headers:{authorization:'Bearer '+process.env.JOB_TICK_SECRET},data:{}}));
  await json(await admin.post('/api/people/invitations'+query,{data:{email:'next-member@example.invalid',role:'requester'}}),201);
  const firstTick=await tick();assert.equal(firstTick.inbox.processed,1);
  const [[sendId,sendBody]]=queued.entries();assert.ok(sendId);assert.match(JSON.parse(sendBody).html,/Accept invitation/);
  const savedMail=(await db.query('select status from delivery_jobs where id=$1',[sendId])).rows[0];assert.equal(savedMail.status,'queued');
  const received=(await db.query('select ticket_id from mailbox_messages where message_id=$1',[inbox[0].message_id])).rows;
  assert.equal(received.length,1);assert.ok(received[0].ticket_id);
  await seed();await exec('docker',['restart',name],{timeout:60000});await ready();assert.ok((await json(await requester.get('/api/tickets/'+ticketData[0].id+query))).messages.some(m=>m.body==='Verified persistent template edit'));assert.equal((await json(await admin.get('/api/catalog'+query))).requests[0].status,'approved');assert.deepEqual((await db.query('SELECT id,password_hash FROM users WHERE id=ANY($1::uuid[]) ORDER BY id',[people.map(p=>p.id)])).rows,hashes);
  await db.query('update delivery_jobs set next_at=now() where id=$1',[sendId]);
  const secondTick=await tick();assert.deepEqual(secondTick.inbox,{processed:0,duplicate:1,rejected:0,suppressed:0});
  assert.equal(secondTick.mail.accepted,1);
  assert.equal((await db.query('select provider_id from delivery_jobs where id=$1',[sendId])).rows[0].provider_id,'fixture-'+sendId);
  const technician = people.find(person => person.key === 'technician');
  browser = await chromium.launch();
  const assignmentContext = await browser.newContext({
    ignoreHTTPSErrors: true, storageState: await requester.storageState(),
  });
  await verifyServiceRequestAssignment(await assignmentContext.newPage(), (name, passed) => {
    assert.equal(passed, true, name);
    console.info('PASS: ' + name);
  }, {
    origin, technician: { email: technician.email, password },
    technicianId: technician.id, technicianName: technician.name, groupId: seedId('group'), groupName: 'Service Desk',
    enableRouting: async () => {
      await json(await admin.post('/api/sla/routing' + query, {
        data: { name: 'Fictional normal-priority routing', priority: 'p3', targetAssigneeId: technician.id },
      }), 201);
    },
  });
  await assignmentContext.close();
  // Run recovery after the browser journey because it revokes the owner's session.
  await json(await withoutOrigin.post('/api/auth/recovery/break-glass',{headers:{authorization:'Bearer '+process.env.RELAY_RECOVERY_SECRET},data:{companyId}}),202);
  await json(await admin.get('/api/me'), 401);
  console.info('PASS: actual Relay image/PostgreSQL/TLS, five roles, tenant/private-note controls, session origin and JSON media-type checks, ordered approvals, signed inbox, receipt reconciliation, tick/recovery callbacks and edit/reseed/restart persistence.');
 }finally{await browser?.close();for(const c of contexts)await c.dispose();if(started)await exec('docker',['rm','--force',name],{timeout:30000});if(proxy)await new Promise(resolve=>proxy.close(resolve));if(mailApi)await new Promise(resolve=>mailApi.close(resolve));await db.end();await rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
