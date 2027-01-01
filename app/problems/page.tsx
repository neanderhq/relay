'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Choice, count, errorMessage, Facts, Field, Filter, FormPanel, ListSearch, LongField, moment, Notice, Person as Owner, readJson, Records, Status } from '../../components/desk';
import { Button } from '../../components/ui/button';
import { sentenceLabel } from '../../lib/labels.ts';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { RecordDrawer } from '../house/record-drawer';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type Person = { id: string; name: string; role: Role };
type Ticket = { id: string; subject: string; status: string };
type Problem = { id: string; number: string; title: string; description: string; status: 'draft' | 'open' | 'known_error' | 'resolved' | 'closed'; rootCause: string | null; workaround: string | null; knownError: string | null; resolution: string | null; ownerId: string | null; version: number };
type History = { id: string; action: string; details: Record<string, unknown>; createdAt: string };
type Detail = { problem: Problem; tickets: Ticket[]; history: History[] };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];

const statuses = ['draft', 'open', 'known_error', 'resolved', 'closed'];

export default function ProblemsPage() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [opened, setOpened] = useState(false); const [panel, setPanel] = useState(''); const [error, setError] = useState('');
  const [search, setSearch] = useState(''); const [status, setStatus] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (problemId?: string) => {
    try {
      const { user } = await readJson(await fetch('/api/me')) as Me;
      setMe(user);
      const companyId = encodeURIComponent(user.companyId);
      const [problemData, ticketData, peopleData] = await Promise.all([
        readJson(await fetch(`/api/problems?companyId=${companyId}`)),
        readJson(await fetch(`/api/tickets?companyId=${companyId}&pageSize=100`)),
        readJson(await fetch(`/api/people/directory?companyId=${companyId}`)),
      ]);
      const problemRows = problemData.problems ?? [];
      setProblems(problemRows);
      setTickets(ticketData.tickets ?? []);
      setPeople((peopleData.people ?? []) as Person[]);
      if (problemId) setDetail(await readJson(await fetch(`/api/problems/${problemId}?companyId=${companyId}`)) as Detail);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load problems.');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(''); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(url: string, method: string, body: Record<string, unknown>, success: string) {
    setBusy(true); setMessage(''); setError('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success); await load(opened ? detail?.problem.id : undefined); return true;
    } catch (cause) {
      setError(errorMessage(cause, 'Unable to save the problem.')); return false;
    } finally { setBusy(false); }
  }

  async function createProblem(form: FormData) {
    if (!me) return false;
    return submit(`/api/problems?companyId=${encodeURIComponent(me.companyId)}`, 'POST', { number: form.get('number'), title: form.get('title'), description: form.get('description'), ownerId: form.get('ownerId') || undefined }, 'Problem created.');
  }

  async function updateProblem(form: FormData) {
    if (!me || !detail) return false;
    return submit(`/api/problems/${detail.problem.id}?companyId=${encodeURIComponent(me.companyId)}`, 'PATCH', {
      version: detail.problem.version, status: form.get('status'), rootCause: form.get('rootCause'), workaround: form.get('workaround'),
      knownError: form.get('knownError'), resolution: form.get('resolution'), ownerId: form.get('ownerId') || null,
    }, 'Problem updated.');
  }

  const isStaff = !!me && staff.includes(me.role);
  const linkedIds = new Set(detail?.tickets.map((ticket) => ticket.id) ?? []);

  const owners = [['', 'Unassigned'], ...people.filter((person) => staff.includes(person.role)).map((person) => [person.id, person.name] as const)] as const;
  const nameOf = (id: string | null) => people.find((person) => person.id === id)?.name ?? 'Unknown user';
  const unlinked = tickets.filter((ticket) => !linkedIds.has(ticket.id));
  const rows = problems.filter((problem) => (!status || problem.status === status) && `${problem.number} ${problem.title} ${problem.description}`.toLowerCase().includes(search.trim().toLowerCase()));
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  const shown = detail?.problem;

  return <main className="desk">
    <PageHeader title="Problems" metadata="Recurring issues, their workarounds and the tickets they cause.">{isStaff && <Button onClick={() => show('new')}><Plus />New problem</Button>}</PageHeader>
    {!opened && <Notice>{message || (!panel && error)}</Notice>}
    {(!me || isStaff) && <><div data-list-tools="">
      <Filter label="Status" value={status} onChange={setStatus} options={[['', 'All statuses'], ...statuses.map((value) => [value, sentenceLabel(value)] as const)]} />
      <ListSearch label="Search problems" value={search} onChange={setSearch} />
    </div>
    <Records label="Problems" rows={rows} open={(problem) => { setMessage(''); setDetail(null); setOpened(true); void load(problem.id); }}
      empty={problems.length ? 'No problems match. Try another search or filter.' : 'No problems yet. Create one when several tickets share a cause.'} columns={[
        { head: count(rows.length, 'problem'), cell: (problem) => <><span>{problem.title}</span><small>{problem.number}</small></> },
        { head: 'Status', cell: (problem) => <Status value={problem.status} /> },
        { head: 'Owner', from: 'sm', cell: (problem) => <Owner id={problem.ownerId} name={nameOf(problem.ownerId)} /> },
      ]} /></>}

    <RecordDrawer wide open={opened} close={() => setOpened(false)} title={shown?.title ?? 'Problem'} footer={isStaff && shown && <>
      <Button variant="outline" disabled={busy || !unlinked.length} onClick={() => show('link')}>Link ticket</Button><Button onClick={() => show('edit')}>Edit</Button></>}>
      {!shown || !detail ? <p role="status">{error || 'Loading…'}</p> : <div className="grid gap-5">
        <Notice>{message}</Notice>
        <div className="desk-part"><p>{shown.description}</p>
          <Facts items={[['Number', shown.number], ['Status', <Status key="status" value={shown.status} />], ['Owner', <Owner key="owner" id={shown.ownerId} name={nameOf(shown.ownerId)} />]]} /></div>
        {([['Root cause', shown.rootCause], ['Workaround', shown.workaround], ['Known error', shown.knownError], ['Resolution', shown.resolution]] as const).filter(([, text]) => text).map(([name, text]) =>
          <section className="desk-part" key={name}><h3>{name}</h3><p className="whitespace-pre-wrap">{text}</p></section>)}
        <section className="desk-part"><h3>Linked tickets</h3>{detail.tickets.length ? <ul className="desk-list">{detail.tickets.map((ticket) => <li key={ticket.id}><Link href={`/tickets/${ticket.id}`}>{ticket.subject}</Link><Status value={ticket.status} /></li>)}</ul> : <p className="text-muted-foreground">No tickets linked.</p>}</section>
        {detail.history.length > 0 && <section className="desk-part"><h3>History</h3><ol className="desk-list">{detail.history.map((entry) => <li key={entry.id}><span>{sentenceLabel(entry.action.replace(/^problem\./, ''))}</span><time dateTime={entry.createdAt}>{moment(entry.createdAt)}</time></li>)}</ol></section>}
      </div>}
    </RecordDrawer>
    <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New problem" submit="Create problem" busy={busy} error={error} onSubmit={createProblem}>
      <Field label="Title" name="title" required /><Field label="Number" name="number" required help="Your own reference, such as PRB-12." />
      <LongField label="Description" name="description" required /><Choice label="Owner" name="ownerId" options={owners} />
    </FormPanel>
    {shown && <FormPanel open={panel === 'edit'} close={() => setPanel('')} title="Edit problem" submit="Save" busy={busy} error={error} onSubmit={updateProblem}>
      <Choice label="Status" name="status" initial={shown.status} options={statuses.map((value) => [value, sentenceLabel(value)] as const)} />
      <Choice label="Owner" name="ownerId" initial={shown.ownerId ?? ''} options={owners} />
      <LongField label="Root cause" name="rootCause" defaultValue={shown.rootCause ?? ''} /><LongField label="Workaround" name="workaround" defaultValue={shown.workaround ?? ''} />
      <LongField label="Known error" name="knownError" defaultValue={shown.knownError ?? ''} /><LongField label="Resolution" name="resolution" help="Required when you resolve the problem." defaultValue={shown.resolution ?? ''} />
    </FormPanel>}
    {shown && <FormPanel small open={panel === 'link'} close={() => setPanel('')} title="Link ticket" submit="Link ticket" busy={busy} error={error}
      onSubmit={(fields) => submit(`/api/problems/${shown.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { ticketId: fields.get('ticketId') }, 'Ticket linked.')}>
      <Choice label="Ticket" name="ticketId" required placeholder="Select a ticket" options={unlinked.map((ticket) => [ticket.id, ticket.subject] as const)} />
    </FormPanel>}
  </main>;
}
