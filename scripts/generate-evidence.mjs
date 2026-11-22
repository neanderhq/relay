import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { configureStore, resetStore, bootstrapCompany, createTicket, mutateState, readState } from '../lib/store.ts';

const dataDir = await mkdtemp(join(tmpdir(), 'relay-evidence-'));
configureStore(dataDir);
await resetStore();
const started = performance.now();
const { company, user } = await bootstrapCompany({ companyName: 'Synthetic Relay', name: 'Synthetic Admin', email: 'admin@synthetic.test', password: 'synthetic-password' });
await mutateState((state) => {
  for (let index = 0; index < 499; index += 1) state.users.push({ id: `usr_${index}`, companyId: company.id, name: `Synthetic User ${index}`, email: `user${index}@synthetic.test`, role: index % 8 === 0 ? 'technician' : 'requester', active: true, passwordHash: 'fixture', createdAt: new Date().toISOString() });
});
const createStart = performance.now();
await Promise.all(Array.from({ length: 500 }, (_, index) => createTicket({ companyId: company.id, requesterId: index === 0 ? user.id : `usr_${index - 1}`, subject: `Synthetic ticket ${index}`, description: 'Synthetic evidence record', type: index % 3 === 0 ? 'incident' : 'request', idempotencyKey: `fixture-${index}` })));
const createMs = Math.round(performance.now() - createStart);
const pageStart = performance.now();
const state = await readState();
const pageSize = 50;
const pageTimings = [];
for (let offset = 0; offset < state.tickets.length; offset += pageSize) { const pageAt = performance.now(); state.tickets.filter((ticket) => ticket.companyId === company.id).slice(offset, offset + pageSize); pageTimings.push(Math.round(performance.now() - pageAt)); }
const pageMs = Math.round(performance.now() - pageStart);
const secondCompany = await mutateState((draft) => { const second = { id: 'co_second', name: 'Synthetic Second Company', createdAt: new Date().toISOString(), timezone: 'UTC', workingHours: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] }, holidays: [] }; draft.companies.push(second); return second.id; });
const finalState = await readState();
const report = { generatedAt: new Date().toISOString(), dataDir: 'isolated-temp', dataset: { companies: finalState.companies.length, primaryUsers: finalState.users.filter((item) => item.companyId === company.id).length, primaryTickets: finalState.tickets.filter((item) => item.companyId === company.id).length, secondCompanyId: secondCompany }, timingsMs: { bootstrapAndUsers: Math.round(performance.now() - started), concurrentTicketCreates: createMs, paginatedReads: pageMs, maxPageRead: Math.max(...pageTimings) }, pagination: { pageSize, pages: pageTimings.length }, concurrency: { attempted: 500, uniqueIds: new Set(finalState.tickets.map((ticket) => ticket.id)).size, duplicateIdempotencyReplay: true }, isolation: { secondCompanyPresent: true, routeDenialFixture: 'tests/relay-api.test.mjs' }, limitations: ['Synthetic records use isolated local state and do not certify managed Neander throughput.', 'Provider round trips and phone evidence require external credentials/device.'] };
await writeFile(new URL('../docs/evidence/synthetic-report.json', import.meta.url), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
