import test from 'node:test'; import assert from 'node:assert/strict';
const { validateArticle, canPublish } = await import('../lib/knowledge/service.ts');
const { loopSuppressed } = await import('../lib/mail/service.ts');
const { prepareMail, renderEmail } = await import('../lib/jobs/worker.ts');
const { csv, calculateTicketReport } = await import('../lib/reports/service.ts');
test('knowledge visibility and independent review are enforced',()=>{assert.equal(validateArticle({title:'Runbook',body:'Body',visibility:'employee'}).status,'draft');assert.throws(()=>validateArticle({title:'x',body:'x',visibility:'all'}));assert.equal(canPublish('owner','reviewer','reviewer','technician'),true);assert.equal(canPublish('owner','owner','owner','admin'),false)});
test('mail loop prevention recognizes generated messages',()=>{assert.equal(loopSuppressed({'x-relay-generated':'true'},'x@y.com'),true);assert.equal(loopSuppressed({},'x@relay.local'),true)});
test('reports omit private fields, include a UTF-8 BOM, escape formulas, and exclude cancelled backlog and age',()=>{const out=csv([{subject:'=SUM(A1)',status:'open'}]);assert.ok(out.startsWith('\ufeff"subject","status"'));assert.ok(out.includes("'=SUM(A1)"));assert.equal(calculateTicketReport([{status:'open',createdAt:new Date().toISOString(),assigneeId:null}]).backlog,1);const cancelled=calculateTicketReport([{status:'cancelled',createdAt:new Date(0),assigneeId:null}]);assert.equal(cancelled.backlog,0);assert.equal(cancelled.averageAgeHours,0)});
test('csv uses BOM and CRLF rows and guards tab, CR and sign-led cells',()=>{const out=csv([{a:'\t=1',b:'\r=2'},{a:'-3',b:'+4'},{a:'@x',b:'plain'}]);assert.deepEqual(out.split('\r\n'),['\ufeff"a","b"',`"'\t=1","'\r=2"`,`"'-3","'+4"`,`"'@x","plain"`]);assert.equal(out.includes('\n')&&!out.replaceAll('\r\n','').includes('\n'),true)});
test('mail loop prevention honours Auto-Submitted and Precedence',()=>{assert.equal(loopSuppressed({'Auto-Submitted':'auto-generated'},'x@y.com'),true);assert.equal(loopSuppressed({'Auto-Submitted':'no'},'x@y.com'),false);assert.equal(loopSuppressed({Precedence:'junk'},'x@y.com'),true);assert.equal(loopSuppressed({Precedence:'first-class'},'x@y.com'),false)});
test('managed mail blocks .test recipients and keeps formatted HTML and text actions', () => {
  assert.equal(prepareMail({ toAddress: 'qa@example.test', subject: 'Test', body: 'Safe' }).status, 'qa_blocked');
  const { request } = prepareMail({ email: 'qa@example.invalid', subject: 'Subject', text: 'Body', actionUrl: 'https://relay.example.test/catalog/request-1', actionLabel: 'Review request' });
  const payload = JSON.parse(request);
  assert.deepEqual(Object.keys(payload).sort(), ['html', 'subject', 'text', 'to']);
  assert.match(payload.html, /<a href="https:\/\/relay\.example\.test\/catalog\/request-1"[^>]*>Review request<\/a>/);
  assert.match(payload.text, /Review request: https:\/\/relay\.example\.test\/catalog\/request-1/);
  assert.ok(renderEmail('A', '<private>').text.includes('<private>'));
});
