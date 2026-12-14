'use client';
import { sentenceLabel } from '../../lib/labels.ts';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useWorkspaceRequest, WorkspaceSignIn } from '../../components/workspace-session';
import { clearDraftAfterResponse, draftStorageKey, readDraft, writeDraft } from '../../lib/drafts.ts';
type Ticket = { id: string; subject: string; type: string; status: string; priority: string; version: number };
type Filters = Record<string, string>;
export default function TicketsPage() {
  const [company, setCompany] = useState(''); const [userId, setUserId] = useState(''); const [draft, setDraft] = useState<Record<string, string>>({}); const [staff, setStaff] = useState(false); const [rows, setRows] = useState<Ticket[]>([]); const [total, setTotal] = useState(0); const [page, setPage] = useState(1); const [filters, setFilters] = useState<Filters>({});
  const [views, setViews] = useState<{ id: string; name: string; filters: Filters }[]>([]); const [selected, setSelected] = useState<string[]>([]); const [message, setMessage] = useState('');
  const [options, setOptions] = useState<{ people: { id: string; name: string }[]; groups: { id: string; name: string }[] }>({ people: [], groups: [] });
  const [help, setHelp] = useState<{ articles: { id: string; title: string; body: string }[]; tickets: Ticket[] }>({ articles: [], tickets: [] });
  const { request, signedOut } = useWorkspaceRequest();

  const list = useCallback(async (id: string, filters: Filters, page = 1) => {
    try {
      const query = new URLSearchParams({ companyId: id, ...filters, page: String(page), pageSize: '25' });
      const response = await request(`/api/tickets?${query}`);
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setRows(data.tickets);
      setTotal(data.total);
      setPage(page);
      setSelected([]);
    } catch (error) {
      setMessage(String(error));
    }
  }, [request]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await request('/api/me', { cache: 'no-store' });
        if (!response) return;
        if (!response.ok) throw new Error('Unable to check your session.');
        const { user } = await response.json();
        const id = user.companyId;
        setUserId(user.id);
        setDraft(readDraft(localStorage, draftStorageKey(user.id, 'new-ticket')));
        setCompany(id);
        setStaff(['admin', 'it_manager', 'technician'].includes(user.role));
        await list(id, {});
        const [viewResponse, optionResponse] = await Promise.all([
          request(`/api/tickets/views?companyId=${id}`),
          request(`/api/tickets/options?companyId=${id}`),
        ]);
        if (!viewResponse || !optionResponse) return;
        if (!viewResponse.ok || !optionResponse.ok) throw new Error('Unable to load ticket views or options.');
        setViews((await viewResponse.json()).views);
        setOptions(await optionResponse.json());
      } catch (error) {
        setMessage(String(error));
      }
    })();
  }, [list, request]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fields = new FormData(form);
    try {
      const response = await request(`/api/tickets?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: fields.get('type'), subject: fields.get('subject'), description: fields.get('description'),
          impact: Number(fields.get('impact')), urgency: Number(fields.get('urgency')),
        }),
      });
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      clearDraftAfterResponse(localStorage, draftStorageKey(userId, 'new-ticket'), response.status);
      setDraft({});
      form.reset();
      setMessage('Ticket submitted. Open it to add files and replies.');
      await list(company, filters);
    } catch (error) {
      setMessage(String(error));
    }
  }

  function saveDraft(form: HTMLFormElement) {
    if (!userId) return;
    const fields = Object.fromEntries(Array.from(new FormData(form), ([name, value]) => [name, String(value)]));
    setDraft(fields);
    writeDraft(localStorage, draftStorageKey(userId, 'new-ticket'), fields);
  }

  async function bulk(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const changes = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, value]) => value !== ''));
    const records = rows.filter((row) => selected.includes(row.id)).map(({ id, version }) => ({ id, version }));
    try {
      const response = await request(`/api/tickets/bulk?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ records, changes }),
      });
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMessage(data.results.map((result: { id: string; ok: boolean; error?: string }) => `${result.id}: ${result.ok ? 'updated' : result.error}`).join('; '));
      await list(company, filters, page);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function searchHelp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get('q'));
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

  async function saveView(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name'));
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

  return <main className="ticketWorkspace"><Link href="/">← Relay workspace</Link><h1>Tickets</h1>
    {signedOut ? <WorkspaceSignIn /> : <p role="status">{message || (!company ? 'Loading tickets…' : '')}</p>}
    {!signedOut && company && <><section className="ticketPanel"><h2>Search help</h2><form onSubmit={searchHelp}><label>Search articles and visible tickets<input name="q" maxLength={200} required /></label><button>Search</button></form>{help.articles.map((a) => <details key={a.id}><summary>{a.title}</summary><p>{a.body}</p></details>)}{help.tickets.map((t) => <p key={t.id}><Link href={`/tickets/${t.id}`}>{t.subject}</Link></p>)}</section><div className="ticketLayout"><section className="ticketPanel" id="submit-request"><h2>Submit a request</h2><form key={userId} onSubmit={submit} onChange={(e) => saveDraft(e.currentTarget)}><label>Type<select name="type" defaultValue={draft.type ?? 'incident'}><option value="incident">Incident</option><option value="service_request">Service request</option></select></label><label>Subject<input name="subject" required maxLength={200} defaultValue={draft.subject ?? ''} /></label><label>Details<textarea name="description" required maxLength={5000} rows={5} defaultValue={draft.description ?? ''} /></label>{['impact','urgency'].map((name) => <label key={name}>{sentenceLabel(name)}<select name={name} defaultValue={draft[name] ?? '3'}>{[1,2,3,4].map((n) => <option key={n} value={n}>{n} — {['critical / enterprise','high / department','normal / team','low / individual'][n-1]}</option>)}</select></label>)}<button disabled={!company}>Submit ticket</button></form></section><section className="ticketPanel"><h2>Work queue · {total} visible</h2><label>Saved view<select defaultValue="" onChange={(e) => { const v = views.find((v) => v.id === e.target.value); if (v) { setFilters(v.filters); void list(company, v.filters); } }}><option value="">Choose a view</option>{views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><form key={JSON.stringify(filters)} onSubmit={(e) => { e.preventDefault(); const f = Object.fromEntries([...new FormData(e.currentTarget).entries()].filter(([,v]) => v !== '')) as Filters; setFilters(f); void list(company, f); }}><label>Search<input name="q" defaultValue={filters.q} maxLength={200} /></label><label>Status<select name="status" defaultValue={filters.status}><option value="">All</option>{['open','in_progress','pending','resolved','closed','reopened','cancelled'].map((s) => <option key={s}>{s}</option>)}</select></label><label>Priority<select name="priority" defaultValue={filters.priority}><option value="">All</option>{['p1','p2','p3','p4'].map((p) => <option key={p}>{p}</option>)}</select></label>{staff && <><label>Assignee<select name="assigneeId" defaultValue={filters.assigneeId}><option value="">All</option><option value="unassigned">Unassigned</option>{options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Group<select name="groupId" defaultValue={filters.groupId}><option value="">All</option>{options.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label></>}<button>Apply filters</button></form><form onSubmit={saveView}><label>Save current filters as<input name="name" required maxLength={100} /></label><button>Save view</button></form><ul className="ticketList">{rows.map((t) => <li key={t.id}>{staff && <label className="rowSelect"><input aria-label={`Select ${t.subject}`} type="checkbox" checked={selected.includes(t.id)} onChange={(e) => setSelected((s) => e.target.checked ? [...s,t.id] : s.filter((id) => id !== t.id))} /></label>}<div><Link href={`/tickets/${t.id}`}>{t.subject}</Link><small>{t.type} · {t.priority} · {t.status}</small></div></li>)}</ul><button disabled={page <= 1} onClick={() => void list(company, filters, page-1)}>Previous</button><span> Page {page} </span><button disabled={page*25 >= total} onClick={() => void list(company, filters, page+1)}>Next</button>{staff && <form onSubmit={bulk}><h3>Update {selected.length} selected tickets</h3><label>Status<select name="status"><option value="">Keep status</option>{['in_progress','pending','resolved','closed'].map((s) => <option key={s}>{s}</option>)}</select></label><label>Resolution (required for resolved/closed)<textarea name="resolution" /></label><label>Assignee<select name="assigneeId"><option value="">Keep assignee</option>{options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button disabled={!selected.length}>Apply bulk update</button></form>}</section></div></>}
  </main>;
}
