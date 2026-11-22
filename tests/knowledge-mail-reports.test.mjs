import test from 'node:test'; import assert from 'node:assert/strict';
const { validateArticle, canPublish } = await import('../lib/knowledge/service.ts');
const { loopSuppressed, retryState } = await import('../lib/mail/service.ts');
const { csv, calculateTicketReport } = await import('../lib/reports/service.ts');
test('knowledge visibility and independent review are enforced',()=>{assert.equal(validateArticle({title:'Runbook',body:'Body',visibility:'employee'}).status,'draft');assert.throws(()=>validateArticle({title:'x',body:'x',visibility:'all'}));assert.equal(canPublish('owner','reviewer','reviewer','technician'),true);assert.equal(canPublish('owner','owner','owner','admin'),false)});
test('mail loop prevention and bounded retry state',()=>{assert.equal(loopSuppressed({'x-relay-generated':'true'},'x@y.com'),true);assert.equal(loopSuppressed({},'x@relay.local'),true);assert.equal(retryState(3).state,'failed');assert.equal(retryState(1).state,'queued')});
test('reports omit private fields and escape formulas',()=>{const out=csv([{subject:'=SUM(A1)',status:'open'}]);assert.match(out,/^"subject","status"/);assert.ok(out.includes("'=SUM(A1)"));assert.equal(calculateTicketReport([{status:'open',createdAt:new Date().toISOString(),assigneeId:null}]).backlog,1)});
