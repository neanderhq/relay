// Fictional, explicit initialization for an empty project. Reruns preserve edits.
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { hashPassword } from '../lib/auth/crypto.ts';
import { defaultWorkingHours, defaultTargets } from '../lib/sla/service.ts';
import { companyId, people, ticketData, articles, seedId } from './template-fixtures.mjs';
export async function seedTemplate(sql, password) {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('relay-template-v1'))`;
    if ((await tx`SELECT id FROM people_audit WHERE action='template.initialized' LIMIT 1`).length) return 'already_initialized';
    if ((await tx`SELECT id FROM companies LIMIT 1`).length) throw new Error('Template initialization requires an empty application database.');
    if (!password || password.length < 16 || password.length > 128) throw new Error('Supply a generated DEMO_PASSWORD of 16–128 characters.');
    const hash = await hashPassword(password), admin = people[0], manager = people[1], technician = people[2];
    await tx`INSERT INTO companies(id,name,slug,timezone,owner_email) VALUES(${companyId},'Juniper Studio','juniper-studio','Europe/London',${admin.email})`;
    for (const p of people) await tx`INSERT INTO users(id,email,name,password_hash) VALUES(${p.id},${p.email},${p.name},${hash})`;
    const department = seedId('department'), site = seedId('site'), group = seedId('group');
    await tx`INSERT INTO departments(id,company_id,name) VALUES(${department},${companyId},'Studio Operations')`;
    await tx`INSERT INTO sites(id,company_id,name) VALUES(${site},${companyId},'Juniper House')`;
    await tx`INSERT INTO groups(id,company_id,name,sensitive) VALUES(${group},${companyId},'Service Desk',false)`;
    for (const p of people) await tx`INSERT INTO memberships(company_id,user_id,role,manager_id,department_id,site_id,group_id) VALUES(${companyId},${p.id},${p.role},${p.id === admin.id ? null : manager.id},${department},${site},${group})`;
    await tx`INSERT INTO sla_policies(id,company_id,name,timezone,working_hours,targets,allowed_pause_statuses) VALUES(${seedId('sla')},${companyId},'Studio business hours','Europe/London',${JSON.stringify(defaultWorkingHours)}::jsonb,${JSON.stringify(defaultTargets)}::jsonb,ARRAY['pending']::text[])`;
    for (const t of ticketData) {
      const resolved = ['resolved', 'closed'].includes(t.status);
      await tx`INSERT INTO tickets(id,company_id,type,subject,description,requester_id,assignee_id,group_id,impact,urgency,priority,status,resolution,resolved_at,closed_at) VALUES(${t.id},${companyId},'incident',${t.subject},${t.description},${t.requesterId},${technician.id},${group},${Number(t.priority.slice(1))},${Number(t.priority.slice(1))},${t.priority},${t.status},${resolved ? 'Confirmed with the requester after the service desk check.' : null},${resolved ? new Date() : null},${t.status === 'closed' ? new Date() : null})`;
      await tx`INSERT INTO ticket_messages(id,ticket_id,author_user_id,visibility,body) VALUES(${seedId('message:' + t.id)},${t.id},${t.requesterId},'public',${t.description})`;
    }
    await tx`INSERT INTO ticket_messages(id,ticket_id,author_user_id,visibility,body) VALUES(${seedId('private-message')},${ticketData[0].id},${technician.id},'private','Check the dock firmware before arranging a replacement display.')`;
    await tx`INSERT INTO assets(id,company_id,asset_tag,type,name,status,custodian_id,site_id,metadata) VALUES(${seedId('asset:0')},${companyId},'DEMO-LAP-001','equipment','Studio laptop','assigned',${people[4].id},${site},'{"fictional":true}'::jsonb),(${seedId('asset:1')},${companyId},'DEMO-DIS-002','equipment','Meeting room display','in_stock',null,${site},'{"fictional":true}'::jsonb)`;
    for (const [i, [title, body, visibility]] of articles.entries()) await tx`INSERT INTO knowledge_articles(id,company_id,title,body,visibility,status,owner_id,published_at) VALUES(${seedId('article:' + i)},${companyId},${title},${body},${visibility},'published',${manager.id},now())`;
    const form = seedId('form');
    await tx`INSERT INTO catalog_forms(id,company_id,item_type,version,title,service_owner_id,schema) VALUES(${form},${companyId},'laptop',1,'Request a laptop',${people[3].id},'{"fields":[{"name":"model","label":"Preferred model","type":"string","required":true,"maxLength":120},{"name":"startDate","label":"Needed by","type":"date","required":true},{"name":"reason","label":"Business reason","type":"string","required":true,"maxLength":1000}]}'::jsonb)`;
    const request = seedId('catalog-request');
    await tx`INSERT INTO catalog_requests(id,company_id,form_id,requester_id,item_type,form_version,form_data,status) VALUES(${request},${companyId},${form},${people[5].id},'laptop',1,${JSON.stringify({model:'Portable design workstation',startDate:new Date(Date.now()+14*86400000).toISOString().slice(0,10),reason:'New design work requires a portable workstation.'})}::jsonb,'pending_approval')`;
    await tx`INSERT INTO catalog_approvals(id,company_id,request_id,stage,approver_id) VALUES(${seedId('approval')},${companyId},${request},'manager',${manager.id}),(${seedId('owner-approval')},${companyId},${request},'service_owner',${people[3].id})`;
    await tx`INSERT INTO people_audit(id,company_id,actor_user_id,action,details) VALUES(${seedId('initialized')},${companyId},${admin.id},'template.initialized','{"fictional":true,"template":"relay"}'::jsonb)`;
    return 'initialized';
  });
}
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  try { console.info('Relay template: ' + await seedTemplate(sql, process.env.DEMO_PASSWORD)); }
  finally { await sql.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => { console.error('Relay template initialization failed; no changes committed. Check configuration and migrations.'); process.exitCode = 1; });
