'use client';
import { Button } from '../../components/ui/button';
import { sentenceLabel } from '../../lib/labels.ts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { Choice, count, Field, Filter, FormPanel, ListSearch, LongField, Notice, Person, Records, Status, day, type Option } from '../../components/desk';
import { WorkspaceAccessStatus, useWorkspaceRequest } from '../../components/workspace-session';
import { clearDraft, draftStorageKey, getDraftStorage, readDraft, writeDraft } from '../../lib/drafts.ts';
type Ticket = { id: string; subject: string; type: string; status: string; priority: string; version: number; assigneeId?: string | null; createdAt: string };
type Filters = Record<string, string>;
const statuses = ['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened', 'cancelled'];
const levels: Option[] = [['1', '1 · Critical, whole company'], ['2', '2 · High, a department'], ['3', '3 · Normal, a team'], ['4', '4 · Low, one person']];
const filterNames = ['q', 'status', 'priority', 'assigneeId', 'groupId'];
const searchDelay = 300;

export default function TicketsPage() {
  const { request, status, retrySessionCheck } = useWorkspaceRequest();
  const [resolution, setResolution] = useState('');
  const [recoveredResolution, setRecoveredResolution] = useState('');

  const [company, setCompany] = useState(''); const [userId, setUserId] = useState(''); const [draft, setDraft] = useState<Record<string, string>>({}); const [staff, setStaff] = useState(false); const [rows, setRows] = useState<Ticket[]>([]); const [total, setTotal] = useState(0); const [page, setPage] = useState(1); const [filters, setFilters] = useState<Filters>({});
  const [views, setViews] = useState<{ id: string; name: string; filters: Filters }[]>([]); const [selected, setSelected] = useState<string[]>([]); const [message, setMessage] = useState('');
  const [options, setOptions] = useState<{ people: { id: string; name: string }[]; groups: { id: string; name: string }[] }>({ people: [], groups: [] });
  const [help, setHelp] = useState<{ id: string; title: string }[]>([]);
  const [panel, setPanel] = useState(''); const [busy, setBusy] = useState(false); const [problem, setProblem] = useState('');
  const [search, setSearch] = useState(''); const timer = useRef<number>(undefined);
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
      const query = new URLSearchParams(window.location.search);
      const first: Filters = Object.fromEntries(filterNames.flatMap((name) => query.get(name) ? [[name, query.get(name)!]] : []));
      setFilters(first);
      setSearch(first.q ?? '');
      await list(id, first);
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
      const opening = window.setTimeout(() => {
        window.history.replaceState(null, '', window.location.pathname);
        setPanel('new');
      }, 0);
      return () => window.clearTimeout(opening);
    }
  }, [company, status]);

  function show(next: string) { setProblem(''); setMessage(''); setHelp([]); setPanel(next); }

  function apply(next: Filters) {
    setFilters(next);
    void list(company, next);
  }

  function filter(name: string, value: string) {
    const next = { ...filters, [name]: value };
    if (!value) delete next[name];
    return next;
  }

  async function submit(fields: FormData) {
    setBusy(true); setProblem('');
    try {
      const response = await request(`/api/tickets?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: fields.get('type'), subject: fields.get('subject'), description: fields.get('description'), impact: Number(fields.get('impact')), urgency: Number(fields.get('urgency')) }),
      });
      if (!response) return false;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      clearDraft(getDraftStorage('localStorage'), draftStorageKey(userId, 'new-ticket'));
      setDraft({});
      setMessage('Ticket submitted. Open it to add files and replies.');
      await list(company, filters);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Unable to submit the ticket.');
      return false;
    } finally { setBusy(false); }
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

  async function bulk(fields: FormData) {
    setBusy(true); setProblem('');
    const changes = Object.fromEntries([...fields].filter(([, value]) => value !== ''));
    try {
      const response = await request(`/api/tickets/bulk?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records: rows.filter((row) => selected.includes(row.id)).map(({ id, version }) => ({ id, version })), changes }),
      });
      if (!response) return false;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const results: { id: string; ok: boolean; error?: string }[] = data.results;
      if (changes.resolution && results.length && results.every((result) => result.ok)) {
        clearDraft(getDraftStorage('sessionStorage'), bulkKey);
        setResolution('');
      }
      const failed = results.filter((result) => !result.ok);
      setMessage([`${count(results.length - failed.length, 'ticket')} updated.`, ...failed.map((result) => `${rows.find((row) => row.id === result.id)?.subject ?? 'Ticket'}: ${result.error}`)].join(' '));
      await list(company, filters, page);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Unable to update the tickets.');
      return false;
    } finally { setBusy(false); }
  }

  async function searchHelp(q: string) {
    if (q.trim().length < 3) { setHelp([]); return; }
    try {
      const response = await request(`/api/help?${new URLSearchParams({ companyId: company, q })}`);
      if (!response) return;
      const data = await response.json();
      if (response.ok) setHelp(data.articles.slice(0, 3));
    } catch { setHelp([]); }
  }

  async function saveView(fields: FormData) {
    const name = String(fields.get('name'));
    setBusy(true); setProblem('');
    try {
      const response = await request(`/api/tickets/views?companyId=${company}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, filters }),
      });
      if (!response) return false;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setViews((views) => [...views.filter((view) => view.id !== data.view.id), data.view]);
      setMessage('View saved.');
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Unable to save the view.');
      return false;
    } finally { setBusy(false); }
  }

  const ready = status === 'active' && !!company, active = Object.keys(filters).length > 0;
  const names = new Map(options.people.map((person) => [person.id, person.name]));
  const people = options.people.map(({ id, name }) => [id, name] as const);
  const view = views.find((view) => JSON.stringify(Object.entries(view.filters).sort()) === JSON.stringify(Object.entries(filters).sort()));
  return <main className="desk">
    <PageHeader title="Tickets">{ready && <Button onClick={() => show('new')}><Plus />New ticket</Button>}</PageHeader>
    {status !== 'active' ? <WorkspaceAccessStatus status={status} retry={retrySessionCheck} /> : <Notice>{message || (!company ? 'Loading Tickets…' : '')}</Notice>}
    {ready && <>
      <div data-list-tools="">
        <Filter label="Status" value={filters.status ?? ''} onChange={(value) => apply(filter('status', value))} options={[['', 'All statuses'], ...statuses.map((value) => [value, sentenceLabel(value)] as const)]} />
        <Filter label="Priority" value={filters.priority ?? ''} onChange={(value) => apply(filter('priority', value))} options={[['', 'All priorities'], ...['p1', 'p2', 'p3', 'p4'].map((value) => [value, value.toUpperCase()] as const)]} />
        {staff && <Filter label="Assignee" value={filters.assigneeId ?? ''} onChange={(value) => apply(filter('assigneeId', value))} options={[['', 'All assignees'], ['unassigned', 'Unassigned'], ...people]} />}
        {staff && options.groups.length > 0 && <Filter label="Group" value={filters.groupId ?? ''} onChange={(value) => apply(filter('groupId', value))} options={[['', 'All groups'], ...options.groups.map(({ id, name }) => [id, name] as const)]} />}
        {views.length > 0 && <Filter label="Saved view" value={view?.id ?? ''} options={[['', 'Saved views'], ...views.map(({ id, name }) => [id, name] as const)]} onChange={(id) => {
          const next = views.find((view) => view.id === id)?.filters ?? {};
          setSearch(next.q ?? ''); apply(next);
        }} />}
        {active && !view && <Button variant="outline" onClick={() => show('view')}>Save view</Button>}
        <ListSearch label="Search tickets" value={search} onChange={(value) => {
          setSearch(value);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => apply(filter('q', value.trim())), searchDelay);
        }} />
      </div>
      {staff && selected.length > 0 && <div className="desk-bulk" role="group" aria-label="Selected tickets"><span>{selected.length} selected</span>
        <Button variant="outline" onClick={() => setSelected([])}>Clear</Button><Button variant="outline" onClick={() => show('bulk')}>Update</Button></div>}
      <Records label="Tickets" rows={rows} href={(row) => `/tickets/${row.id}`}
        pick={staff ? { chosen: selected, label: (row) => `Select ${row.subject}`, toggle: (id, on) => setSelected((current) => on ? [...current, id] : current.filter((item) => item !== id)) } : undefined}
        empty={active ? 'No tickets match. Try another search or filter.' : 'No tickets yet. Report a problem or ask for something new.'}
        columns={[
          { head: count(total, 'ticket'), cell: (row) => <><span>{row.subject}</span><small>{sentenceLabel(row.type)}</small></> },
          { head: 'Status', cell: (row) => <Status value={row.status} /> },
          { head: 'Priority', from: 'sm', cell: (row) => row.priority.toUpperCase() },
          ...(staff ? [{ head: 'Assignee', from: 'lg' as const, cell: (row: Ticket) => <Person id={row.assigneeId} name={names.get(row.assigneeId ?? '')} /> }] : []),
          { head: 'Created', from: 'lg', cell: (row) => day(row.createdAt) },
        ]} />
      {total > 25 && <nav className="desk-pager" aria-label="Pages"><span>Page {page} of {Math.ceil(total / 25)}</span>
        <Button variant="outline" disabled={page <= 1} onClick={() => void list(company, filters, page - 1)}>Previous</Button>
        <Button variant="outline" disabled={page * 25 >= total} onClick={() => void list(company, filters, page + 1)}>Next</Button></nav>}

      <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New ticket" submit="Submit ticket" busy={busy} error={problem} kept onSubmit={submit}>
        <Choice label="Type" name="type" value={draft.type ?? 'incident'} onChange={(value) => saveDraft('type', value)} options={[['incident', 'Incident'], ['service_request', 'Service request']]}
          help={(draft.type ?? 'incident') === 'incident' ? 'Something stopped working, such as a broken headset.' : 'You need something new, such as a headset.'} />
        <Field label="Subject" name="subject" required maxLength={200} value={draft.subject ?? ''} onChange={(event) => {
          saveDraft('subject', event.target.value);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void searchHelp(event.target.value), searchDelay);
        }} />
        {help.length > 0 && <section className="desk-part" aria-label="Help articles"><h3>This may help</h3><ul className="desk-list">{help.map((article) => <li key={article.id}><Link href={`/knowledge?article=${article.id}`}>{article.title}</Link></li>)}</ul></section>}
        <LongField label="Details" name="description" required maxLength={5000} rows={5} value={draft.description ?? ''} onChange={(event) => saveDraft('description', event.target.value)} />
        {['impact', 'urgency'].map((name) => <Choice key={name} label={sentenceLabel(name)} name={name} value={draft[name] ?? '3'} options={levels} onChange={(value) => saveDraft(name, value)} />)}
        <p className="text-sm text-muted-foreground">Need equipment or software that requires approval? Use the <Link href="/catalog">service catalog</Link>.</p>
      </FormPanel>
      <FormPanel small open={panel === 'view'} close={() => setPanel('')} title="Save view" description="Keeps the filters you chose, so you can return to them." submit="Save view" busy={busy} error={problem} onSubmit={saveView}>
        <Field label="Name" name="name" required maxLength={100} />
      </FormPanel>
      <FormPanel small open={panel === 'bulk'} close={() => setPanel('')} title={`Update ${count(selected.length, 'ticket')}`} submit="Update" busy={busy} error={problem} onSubmit={bulk}>
        <Choice label="Status" name="status" options={[['', 'Keep status'], ...['in_progress', 'pending', 'resolved', 'closed'].map((value) => [value, sentenceLabel(value)] as const)]} />
        <Choice label="Assignee" name="assigneeId" options={[['', 'Keep assignee'], ...people]} />
        <LongField label="Resolution" name="resolution" help="Required for resolved and closed tickets." value={resolution} onChange={(event) => editResolution(event.target.value)} />
        {recoveredResolution && <Button type="button" variant="outline" onClick={() => editResolution(recoveredResolution)}>Use recovered resolution</Button>}
      </FormPanel>
    </>}
  </main>;
}
