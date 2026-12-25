'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type Person = { id: string; name: string; role: Role };
type Ticket = { id: string; subject: string; status: string };
type Problem = { id: string; number: string; title: string; description: string; status: 'draft' | 'open' | 'known_error' | 'resolved' | 'closed'; rootCause: string | null; workaround: string | null; knownError: string | null; resolution: string | null; ownerId: string | null; version: number };
type History = { id: string; action: string; details: Record<string, unknown>; createdAt: string };
type Detail = { problem: Problem; tickets: Ticket[]; history: History[] };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `Request failed (${response.status})`), { status: response.status });
  return data;
}

export default function ProblemsPage() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [selectedId, setSelectedId] = useState('');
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
      const targetId = problemId && problemRows.some((problem: Problem) => problem.id === problemId) ? problemId : problemRows[0]?.id ?? '';
      setSelectedId(targetId);
      if (targetId) setDetail(await readJson(await fetch(`/api/problems/${targetId}?companyId=${companyId}`)) as Detail);
      else setDetail(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load problems.');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(''); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(url: string, method: string, body: Record<string, unknown>, success: string) {
    setBusy(true); setMessage('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success); await load(selectedId);
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      setMessage(status === 409 ? `Conflict: ${error instanceof Error ? error.message : 'This problem changed. Reload and try again.'}` : error instanceof Error ? error.message : 'Unable to save the problem.');
    } finally { setBusy(false); }
  }

  async function createProblem(form: FormData) {
    if (!me) return;
    await submit(`/api/problems?companyId=${encodeURIComponent(me.companyId)}`, 'POST', { number: form.get('number'), title: form.get('title'), description: form.get('description'), ownerId: form.get('ownerId') || undefined }, 'Problem created.');
  }

  async function updateProblem(form: FormData) {
    if (!me || !detail) return;
    await submit(`/api/problems/${detail.problem.id}?companyId=${encodeURIComponent(me.companyId)}`, 'PATCH', {
      version: detail.problem.version, status: form.get('status'), rootCause: form.get('rootCause'), workaround: form.get('workaround'),
      knownError: form.get('knownError'), resolution: form.get('resolution'), ownerId: form.get('ownerId') || null,
    }, 'Problem updated.');
  }

  const isStaff = !!me && staff.includes(me.role);
  const linkedIds = new Set(detail?.tickets.map((ticket) => ticket.id) ?? []);

  return <main className="ticketWorkspace"><Link href="/">← Neander IT Service Desk workspace</Link>
    <h1>Problems</h1>
    <p>Track recurring issues, linked tickets, workarounds, and resolution history.</p>
    {message && <p role="status" aria-live="polite">{message}</p>}

    {isStaff && <section className="ticketPanel" aria-labelledby="create-problem-heading">
      <h2 id="create-problem-heading">Create a problem</h2>
      <form action={createProblem}>
        <label>Problem number <input name="number" required /></label>
        <label>Title <input name="title" required /></label>
        <label>Description <textarea name="description" required /></label>
        <label>Owner <select name="ownerId" defaultValue=""><option value="">Unassigned</option>{people.filter((person) => staff.includes(person.role)).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <button disabled={busy}>Create problem</button>
      </form>
    </section>}

    <section className="ticketPanel" aria-labelledby="problem-list-heading">
      <h2 id="problem-list-heading">Problem records</h2>
      {problems.length === 0 ? <p>No problems found.</p> : <ul>{problems.map((problem) => <li key={problem.id}>
        <button type="button" aria-current={selectedId === problem.id ? 'true' : undefined} onClick={() => { setSelectedId(problem.id); void load(problem.id); }}>{problem.number}: {problem.title} ({problem.status}) · Owner {problem.ownerId ? people.find((person) => person.id === problem.ownerId)?.name ?? 'Unknown user' : 'Unassigned'}</button>
      </li>)}</ul>}
    </section>

    {detail && <section className="ticketPanel" aria-labelledby="problem-detail-heading">
      <h2 id="problem-detail-heading">{detail.problem.number}: {detail.problem.title}</h2>
      <p>{detail.problem.description}</p>
      {isStaff && <p>Owner: {detail.problem.ownerId ? people.find((person) => person.id === detail.problem.ownerId)?.name ?? 'Unknown user' : 'Unassigned'}</p>}
      {isStaff && <form action={updateProblem}>
        <label>Status <select name="status" defaultValue={detail.problem.status}><option value="draft">Draft</option><option value="open">Open</option><option value="known_error">Known error</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></label>
        <label>Root cause <textarea name="rootCause" defaultValue={detail.problem.rootCause ?? ''} /></label>
        <label>Workaround <textarea name="workaround" defaultValue={detail.problem.workaround ?? ''} /></label>
        <label>Known error <textarea name="knownError" defaultValue={detail.problem.knownError ?? ''} /></label>
        <label>Resolution (required when resolving) <textarea name="resolution" defaultValue={detail.problem.resolution ?? ''} /></label>
        <label>Owner <select name="ownerId" defaultValue={detail.problem.ownerId ?? ''}><option value="">Unassigned</option>{people.filter((person) => staff.includes(person.role)).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <button disabled={busy}>Save problem</button>
      </form>}

      {isStaff && <form onSubmit={(event) => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        void submit(`/api/problems/${detail.problem.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { ticketId: form.get('ticketId') }, 'Ticket linked to problem.');
      }}>
        <h3>Link a ticket</h3>
        <label>Ticket <select name="ticketId" required defaultValue=""><option value="" disabled>Select an unlinked ticket</option>{tickets.filter((ticket) => !linkedIds.has(ticket.id)).map((ticket) => <option key={ticket.id} value={ticket.id}>{ticket.subject} ({ticket.status})</option>)}</select></label>
        <button disabled={busy || tickets.every((ticket) => linkedIds.has(ticket.id))}>Link ticket</button>
      </form>}

      <h3>Linked tickets</h3>
      {detail.tickets.length ? <ul>{detail.tickets.map((ticket) => <li key={ticket.id}>{ticket.subject} · {ticket.status}</li>)}</ul> : <p>No visible tickets are linked.</p>}
      <h3>History</h3>
      {detail.history.length ? <ol>{detail.history.map((entry) => <li key={entry.id}><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time> · {entry.action}{Object.keys(entry.details).length > 0 && <details><summary>Details</summary><pre>{JSON.stringify(entry.details, null, 2)}</pre></details>}</li>)}</ol> : <p>No history recorded.</p>}
    </section>}
  </main>;
}
