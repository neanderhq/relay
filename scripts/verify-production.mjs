import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { freePort,waitReady } from './test-server.mjs';
import project from '../project.json' with { type:'json' };
const image=process.env.NEANDER_TEMPLATE_IMAGE||'neander-app-starter:ci';
const name='starter-check-'+randomUUID(),port=await freePort(),origin=`http://127.0.0.1:${port}`;
let browser;
try {
  execFileSync('docker',['run','--detach','--name',name,'--publish',`127.0.0.1:${port}:8080`,image],{stdio:'pipe'});
  await waitReady(origin);
  const response=await fetch(origin+'/api/health');assert.deepEqual(await response.json(),{status:'ok'});
  assert.equal((await fetch(origin+'/invitations/accept?token=x')).status,200);
  assert.equal((await fetch(origin+'/forgot-password')).status,200);
  assert.equal((await fetch(origin+'/reset?token=smoke')).status,200);
  assert.equal((await fetch(origin+'/api/missing')).status,404);
  browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin,{waitUntil:'networkidle'});
  assert.equal(await page.title(),project.name);await page.getByRole('heading',{name:'Work clearly. Resolve reliably.'}).waitFor();
  for(const [path,heading,section] of [['/changes','Changes','Change requests'],['/knowledge','Knowledge','Articles'],['/problems','Problems','Problem records']]){
    const response=await page.goto(origin+path,{waitUntil:'networkidle'});assert.equal(response?.status(),200,`${path} page response`);
    await page.getByRole('heading',{name:heading,exact:true}).waitFor();await page.getByRole('heading',{name:section,exact:true}).waitFor();
  }
  await page.goto(origin,{waitUntil:'networkidle'});
  const assets=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')));
  assert.ok(assets.some(s=>s.startsWith('/_next/static/')));
  for(const asset of assets){const r=await fetch(new URL(asset,origin));assert.equal(r.status,200);}
  mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
  execFileSync('docker',['restart',name],{stdio:'pipe'});await waitReady(origin);await page.reload();await page.getByRole('heading',{name:'Work clearly. Resolve reliably.'}).waitFor();
  console.log('PASS: built-container health/404, rendered shell, static JS, restart and mobile-width smoke. Seeded product behavior is covered separately by test:template.');
} finally {
  await browser?.close();const result=spawnSync('docker',['rm','--force',name],{stdio:'pipe'});
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
