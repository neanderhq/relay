import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { registerManagedSchedule, scheduleToken } from '../lib/jobs/schedule.ts';
import { handler } from '../lambda/jobs-tick.mjs';

test('registers the managed job function with a stable schedule and a scoped callback', async t => {
  const calls=[];
  const server=createServer(async (req,res) => {
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    calls.push({method:req.method,path:req.url,auth:req.headers.authorization,body});
    if (req.url === '/jobs') {
      res.writeHead(req.headers.authorization === 'Bearer ' + scheduleToken() ? 200 : 401).end();
    } else if (req.method === 'POST') {
      res.writeHead(409, {'Content-Type':'application/json','x-amzn-errortype':'ConflictException'}).end('{}');
    } else {
      res.writeHead(200, {'Content-Type':'application/json'}).end('{}');
    }
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const original={};
  const values={
    JOB_TICK_SECRET:'fictional-managed-relay-secret-for-test',
    RELAY_PUBLIC_URL:origin,
    RELAY_TICK_URL:origin+'/jobs',
    RELAY_TICK_FUNCTION_ARN:'arn:aws:lambda:us-east-1:111111111111:function:relay-fictional',
    AWS_REGION:'us-east-1',
    AWS_SCHEDULER_GROUP:'relay-fictional-group',
    AWS_SCHEDULER_EXECUTION_ROLE_ARN:'arn:aws:iam::111111111111:role/fictional',
    AWS_ENDPOINT_URL_SCHEDULER:origin,
    AWS_ACCESS_KEY_ID:'relay-fixture-key',
    AWS_SECRET_ACCESS_KEY:'relay-fixture-secret',
  };
  for (const [key,value] of Object.entries(values)) {
    original[key]=process.env[key];
    process.env[key]=value;
  }
  t.after(() => {
    server.close();
    for (const [key,value] of Object.entries(original)) {
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  });

  assert.equal(await registerManagedSchedule(),true);
  assert.deepEqual(calls.map(c=>c.method),['POST','PUT']);
  assert.equal(calls[0].path,calls[1].path);
  assert.match(calls[0].path,/^\/schedules\/relay-jobs-[0-9a-f]{20}$/);
  assert.ok(calls.every(c=>c.auth?.startsWith('AWS4-HMAC-SHA256 ')));
  const schedule=calls[1].body;
  assert.equal(schedule.GroupName,values.AWS_SCHEDULER_GROUP);
  assert.equal(schedule.ScheduleExpression,'rate(1 minute)');
  assert.equal(schedule.Target.Arn,values.RELAY_TICK_FUNCTION_ARN);
  const event=JSON.parse(schedule.Target.Input);
  assert.equal(event.token,scheduleToken());
  assert.equal(JSON.stringify(schedule).includes(values.JOB_TICK_SECRET),false);
  await assert.rejects(handler({token:'not-a-token'}),/missing/);
  await handler(event);
  assert.equal(calls[2].path,'/jobs');
});
