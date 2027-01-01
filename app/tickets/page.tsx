'use client';
import { Button } from '../../components/ui/button';
import { sentenceLabel } from '../../lib/labels.ts';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { WorkspaceAccessStatus, useWorkspaceRequest } from '../../components/workspace-session';
import { clearDraft, draftStorageKey, getDraftStorage, readDraft, writeDraft } from '../../lib/drafts.ts';
type Ticket = { id: string; subject: string; type: string; status: string; priority: string; version: number };
type Filters = Record<string, string>;
export default function TicketsPage() {
  const { request, status, retrySessionCheck } = useWorkspaceRequest();
  const [resolution, setResolution] = useState('');
  const [recoveredResolution, setRecoveredResolution] = useState('');

  const [company, setCompany] = useState(''); const [userId, setUserId] = useState(''); const [draft, setDraft] = useState<Record<string, string>>({}); const [staff, setStaff] = useState(false); const [rows, setRows] = useState<Ticket[]>([]); const [total, setTotal] = useState(0); const [page, setPage] = useState(1); const [filters, setFilters] = useState<Filters>({});
  const [views, setViews] = useState<{ id: string; name: string; filters: Filters }[]>([]); const [selected, setSelected] = useState<string[]>([]); const [message, setMessage] = useState('');
  const [options, setOptions] = useState<{ people: { id: string; name: string }[]; groups: { id: string; name: string }[] }>({ people: [], groups: [] });
  const [help, setHelp] = useState<{ articles: { id: string; title: string; body: string }[]; tickets: Ticket[] }>({ articles: [], tickets: [] });
  const bulkKey = draftStorageKey(userId, `bulk-resolution:${company}`);
  const list = useCallback(async (id: string, f: Filters, p = 1) => {
    try {
      const response = await request(`/api/tickets?${new URLSearchParams({ companyId: id, ...f, page: String(p), pageSize: '25' })}`);
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setRows(data.tickets);
      setTotal(data.total);
      setPage(p);
      setSelected([]);
    } catch (error) {
      setMessage(String(error));
    }
  }, [request]);

  useEffect(() => {
    async function openTickets() {
      const response = await request('/api/me', { cache: 'no-store' });
      if (!response) return;
      if (!response.ok) throw new Error('Unable to check your session.');
      const { user } = await response.json();
      const id = user.companyId;
      setDraft(readDraft(getDraftStorage('localStorage'), draftStorageKey(user.id, 'new-ticket')));
      setRecoveredResolution(readDraft(getDraftStorage('sessionStorage'), draftStorageKey(user.id, `bulk-resolution:${id}`)).resolution ?? '');
      setUserId(user.id);
      setCompany(id);
      setStaff(['admin', 'it_manager', 'technician'].includes(user.role));
      await list(id, {});
      const [savedViews, queueOptions] = await Promise.all([
        request(`/api/tickets/views?companyId=${id}`),
        request(`/api/tickets/options?companyId=${id}`),
      ]);
      if (!savedViews || !queueOptions) return;
      if (!savedViews.ok || !queueOptions.ok) throw new Error('Unable to load work queue options.');
      setViews((await savedViews.json()).views ?? []);
      setOptions(await queueOptions.json());
    }
    void openTickets().catch((error: Error) => setMessage(error.message));
  }, [list, request]);

  useEffect(() => {
    if (company && status === 'active' && window.location.hash === '#submit-request') {
      document.getElementById('submit-request')?.scrollIntoView();
    }
  }, [company, status]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    try {
      const response = await request(`/api/tickets?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: fields.get('type'), subject: fields.get('subject'), description: fields.get('description'), impact: Number(fields.get('impact')), urgency: Number(fields.get('urgency')) }),
      });
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const current = new FormData(form);
      if ([...fields].every(([key, value]) => current.get(key) === value)) {
        clearDraft(getDraftStorage('localStorage'), draftStorageKey(userId, 'new-ticket'));
        setDraft({});
      }
      setMessage('Ticket submitted. Open it to add files and replies.');
      await list(company, filters);
    } catch (error) {
      setMessage(String(error));
    }
  }

  function saveDraft(name: string, value: string) {
    const fields = { ...draft, [name]: value };
    writeDraft(getDraftStorage('localStorage'), draftStorageKey(userId, 'new-ticket'), fields);
    setDraft(fields);
  }

  function editResolution(value: string) {
    setResolution(value);
    setRecoveredResolution('');
    writeDraft(getDraftStorage('sessionStorage'), bulkKey, { resolution: value });
  }

  async function bulk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const changes = Object.fromEntries([...fields].filter(([, value]) => value !== ''));
    try {
      const response = await request(`/api/tickets/bulk?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records: rows.filter((row) => selected.includes(row.id)).map(({ id, version }) => ({ id, version })), changes }),
      });
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const results: { id: string; ok: boolean; error?: string }[] = data.results;
      if (changes.resolution && results.length && results.every((result) => result.ok) && new FormData(form).get('resolution') === changes.resolution) {
        clearDraft(getDraftStorage('sessionStorage'), bulkKey);
        setResolution('');
      }
      setMessage(results.map((result) => `${result.id}: ${result.ok ? 'updated' : result.error}`).join('; '));
      await list(company, filters, page);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function searchHelp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = String(new FormData(event.currentTarget).get('q'));
    try {
      const response = await request(`/api/help?${new URLSearchParams({ companyId: company, q })}`);
      if (!response) return;
      const data = await response.json();
      if (response.ok) setHelp(data);
      else setMessage(data.error);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function saveView(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name'));
    try {
      const response = await request(`/api/tickets/views?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, filters }),
      });
      if (!response) return;
      const data = await response.json();
      if (response.ok) setViews((views) => [...views.filter((view) => view.id !== data.view.id), data.view]);
      else setMessage(data.error);
    } catch (error) {
      setMessage(String(error));
    }
  }

  return <main className="ticketWorkspace queuePage"><h1>Tickets</h1>{status !== 'active' ? <WorkspaceAccessStatus status={status} retry={retrySessionCheck} /> : <p role="status" id={company ? undefined : 'submit-request'}>{message || (!company ? 'Loading Tickets…' : '')}</p>}
    {status === 'active' && company && <><section aria-label="Search help" className="ticketPanel helpSearch"><form onSubmit={searchHelp}><label>Search articles and visible tickets<input name="q" maxLength={200} required /></label><Button type="submit" variant="secondary" className="bg-foreground text-background" data-action="search">Search</Button></form>{help.articles.map((a) => <details key={a.id}><summary>{a.title}</summary><p>{a.body}</p></details>)}{help.tickets.map((t) => <p key={t.id}><Link prefetch={false} href={`/tickets/${t.id}`}>{t.subject}</Link></p>)}</section><div className="ticketLayout"><section className="ticketPanel" id="submit-request"><h2>Submit a request</h2>
    <p>Track service tickets in the work queue. For catalog forms that require approval, use the <Link href="/catalog">service catalog</Link>.</p>
    <form onSubmit={submit}><label>
      Type
      <select name="type" aria-describedby="request-type-help" value={draft.type ?? 'incident'} onChange={(e) => saveDraft('type', e.target.value)}>
        <option value="incident">Incident</option>
        <option value="service_request">Service request</option>
      </select>
    </label>
    <ul className="requestTypeHelp" id="request-type-help">
      <li><strong>Incident</strong> — report something that stopped working, such as a broken headset.</li>
      <li><strong>Service request</strong> — ask for something new, such as a new headset.</li>
    </ul>
    <label>Subject<input name="subject" required maxLength={200} value={draft.subject ?? ''} onChange={(e) => saveDraft('subject', e.target.value)} /></label><label>Details<textarea name="description" required maxLength={5000} rows={5} value={draft.description ?? ''} onChange={(e) => saveDraft('description', e.target.value)} /></label>{['impact','urgency'].map((name) => <label key={name}>{sentenceLabel(name)}<select name={name} value={draft[name] ?? '3'} onChange={(e) => saveDraft(name, e.target.value)}>{[1,2,3,4].map((n) => <option key={n} value={n}>{n} — {['critical / enterprise','high / department','normal / team','low / individual'][n-1]}</option>)}</select></label>)}<Button type="submit" disabled={!company}>Submit ticket</Button></form></section><section className="ticketPanel workQueue"><h2>Work queue · {total} visible</h2><label>Saved view<select defaultValue="" onChange={(e) => { const v = views.find((v) => v.id === e.target.value); if (v) { setFilters(v.filters); void list(company, v.filters); } }}><option value="">Choose a view</option>{views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><form key={JSON.stringify(filters)} onSubmit={(e) => { e.preventDefault(); const f = Object.fromEntries([...new FormData(e.currentTarget).entries()].filter(([,v]) => v !== '')) as Filters; setFilters(f); void list(company, f); }}><label>Search<input name="q" defaultValue={filters.q} maxLength={200} /></label><label>Status<select name="status" defaultValue={filters.status}><option value="">All</option>{['open','in_progress','pending','resolved','closed','reopened','cancelled'].map((s) => <option key={s}>{s}</option>)}</select></label><label>Priority<select name="priority" defaultValue={filters.priority}><option value="">All</option>{['p1','p2','p3','p4'].map((p) => <option key={p}>{p}</option>)}</select></label>{staff && <><label>Assignee<select name="assigneeId" defaultValue={filters.assigneeId}><option value="">All</option><option value="unassigned">Unassigned</option>{options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Group<select name="groupId" defaultValue={filters.groupId}><option value="">All</option>{options.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label></>}<Button type="submit" variant="outline">Apply filters</Button></form><form onSubmit={saveView}><label>Save current filters as<input name="name" required maxLength={100} /></label><Button type="submit" variant="outline">Save view</Button></form><ul className="ticketList">{rows.map((t) => <li data-record-row key={t.id}>{staff && <label className="rowSelect"><input aria-label={`Select ${t.subject}`} type="checkbox" checked={selected.includes(t.id)} onChange={(e) => setSelected((s) => e.target.checked ? [...s,t.id] : s.filter((id) => id !== t.id))} /></label>}<div><Link prefetch={false} href={`/tickets/${t.id}`}>{t.subject}</Link><small>{sentenceLabel(t.type)} · {t.priority} · {t.status}</small></div></li>)}</ul><button disabled={page <= 1} onClick={() => void list(company, filters, page-1)}>Previous</button><span> Page {page} </span><button disabled={page*25 >= total} onClick={() => void list(company, filters, page+1)}>Next</button>{staff && <form onSubmit={bulk}><h3>Update {selected.length} selected tickets</h3><label>Status<select name="status"><option value="">Keep status</option>{['in_progress','pending','resolved','closed'].map((s) => <option key={s}>{s}</option>)}</select></label><label>Resolution (required for resolved/closed)<textarea name="resolution" value={resolution} onChange={(e) => editResolution(e.target.value)} /></label>
      {recoveredResolution && <button type="button" onClick={() => editResolution(recoveredResolution)}>Use recovered resolution</button>}
      <label>Assignee<select name="assigneeId"><option value="">Keep assignee</option>{options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button disabled={!selected.length}>Apply bulk update</button></form>}</section></div></>}</main>;
}
