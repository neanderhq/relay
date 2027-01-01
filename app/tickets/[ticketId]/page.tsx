'use client';
import { TicketAttachment } from '../../../components/ticket-attachment';
import { PageHeader } from '../../house/page-header';
import { Button } from '../../../components/ui/button';
import { sentenceLabel } from '../../../lib/labels.ts';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Choice, errorMessage, Field, FormPanel, LongField, moment, Notice, Person, Status } from '../../../components/desk';
import { clearDraftAfterResponse, draftStorageKey, readDraft, writeDraft } from '../../../lib/drafts.ts';
type Detail = {
  ticket: { id: string; subject: string; description: string; type: string; priority: string; status: string; version: number; impact: number; urgency: number; assigneeId?: string | null; groupId?: string | null; cancellationReason?: string | null; assigneeName?: string | null; groupName?: string | null; sla?: { responseDueAt: string; resolutionDueAt: string; responseBreached: boolean; resolutionBreached: boolean; paused: boolean } | null; resolution: string | null };
  messages: { id: string; body: string; visibility: string; createdAt: string }[]; attachments: { id: string; filename: string; visibility: string }[];
  tasks: { id: string; title: string; status: string }[]; links: { id: string; ticketId: string; linkedTicketId: string; relation: string }[]; children: { id: string; subject: string; status: string }[];
};
const levels = [['1', '1 · Critical'], ['2', '2 · High'], ['3', '3 · Normal'], ['4', '4 · Low']] as const;
const statuses = ['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened', 'cancelled'];

export default function TicketDetail({ params }: { params: Promise<{ ticketId: string }> }) {
  const [id, setId] = useState(''); const [company, setCompany] = useState(''); const [userId, setUserId] = useState(''); const [staff, setStaff] = useState(false); const [data, setData] = useState<Detail | null>(null); const [message, setMessage] = useState(''); const [body, setBody] = useState(''); const [busy, setBusy] = useState(false); const [panel, setPanel] = useState(''); const [error, setError] = useState(''); const [status, setStatus] = useState(''); const [reason, setReason] = useState(''); const [queue, setQueue] = useState<{ id: string; subject: string; type: string }[]>([]); const replyKey = useRef('');
  const [options, setOptions] = useState<{ people: { id: string; name: string }[]; groups: { id: string; name: string }[] }>({ people: [], groups: [] });
  async function load(ticket: string, company: string) { const r = await fetch(`/api/tickets/${ticket}?companyId=${company}`); const d = await r.json(); if (!r.ok) { setError(d.error); return; } setData(d); setStatus(d.ticket.status); setReason(''); }
  useEffect(() => {
    void (async () => {
      try {
        const { ticketId } = await params;
        const response = await fetch('/api/me');
        if (!response.ok) throw new Error('Sign in to view this ticket.');
        const { user } = await response.json();
        const canAssign = ['admin', 'it_manager', 'technician'].includes(user.role);
        setId(ticketId);
        setUserId(user.id);
        setBody(readDraft(localStorage, draftStorageKey(user.id, ticketId)).body ?? '');
        setCompany(user.companyId);
        setStaff(canAssign);
        try {
          // Load choices before mounting the selects so their saved IDs have matching options.
          if (canAssign) {
            const [response, tickets] = await Promise.all([fetch(`/api/tickets/options?companyId=${user.companyId}`), fetch(`/api/tickets?companyId=${user.companyId}&pageSize=100`)]);
            if (!response.ok || !tickets.ok) throw new Error('Unable to load assignment options.');
            setOptions(await response.json());
            setQueue((await tickets.json()).tickets);
          }
        } finally {
          await load(ticketId, user.companyId);
        }
      } catch (error) {
        setError(errorMessage(error, 'Unable to load the ticket.'));
      }
    })();
  }, [params]);
  async function mutate(path: string, value: unknown, method = 'POST') {
    setBusy(true); setError(''); setMessage('');
    try {
      const multipart = value instanceof FormData;
      const r = await fetch(`/api/tickets/${id}${path}?companyId=${company}`, {
        method,
        headers: multipart ? undefined : { 'content-type': 'application/json' },
        body: multipart ? value : JSON.stringify(value),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      await load(id, company);
      setMessage(path === '' && method === 'PATCH' ? `Saved as ${sentenceLabel(d.ticket.status).toLowerCase()}.` : 'Saved.');
      return r.status;
    } catch (e) {
      setError(errorMessage(e, 'Unable to save.'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const ticket = data?.ticket;
  const notice = <Notice>{message || (!panel && error)}</Notice>;
  if (!data || !ticket) return <main className="desk">{notice}</main>;
  const open = ['open', 'in_progress', 'pending', 'reopened'].includes(ticket.status), request = ticket.type === 'service_request';
  const canCancel = request && open;
  const others = queue.filter((row) => row.id !== id), subjectOf = (key: string) => queue.find((row) => row.id === key)?.subject ?? 'Open ticket';
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  async function update(fields: FormData) {
    const changes = Object.fromEntries([...fields].filter(([, value]) => value !== ''));
    await mutate('', { ...changes, impact: Number(fields.get('impact')), urgency: Number(fields.get('urgency')), version: ticket!.version }, 'PATCH');
  }
  const due = (at: string, late: boolean) => <span className={late ? 'text-destructive' : undefined}>{moment(at)}{late ? ' · Missed' : ''}</span>;
  return <main className="desk ticketDetail">
    <PageHeader title={ticket.subject} status={<Status value={ticket.status} />} metadata={`${sentenceLabel(ticket.type)} · ${ticket.priority.toUpperCase()}`}>
      {!staff && ['resolved', 'closed'].includes(ticket.status) && <Button variant="outline" disabled={busy} onClick={() => void mutate('', { status: 'reopened', version: ticket.version }, 'PATCH')}>Reopen</Button>}
      {!staff && canCancel && <Button variant="outline" disabled={busy} onClick={() => show('cancel')}>Cancel request</Button>}
    </PageHeader>
    {notice}
    <div className="desk-ticket">
      <div className="grid gap-4">
        {ticket.cancellationReason && <section className="desk-panel"><h2>Cancellation reason</h2><p className="desk-article">{ticket.cancellationReason}</p></section>}
        {ticket.resolution && <section className="desk-panel"><h2>Resolution</h2><p className="desk-article">{ticket.resolution}</p></section>}
        <section className="desk-panel"><h2>Conversation</h2><div className="desk-talk">
          {data.messages[0]?.body !== ticket.description && <article><p>{ticket.description}</p></article>}
          {data.messages.map((m) => <article key={m.id} data-private={m.visibility === 'private' ? '' : undefined}><p>{m.body}</p><small>{m.visibility === 'private' ? 'Private IT note' : 'Public reply'} · <time dateTime={m.createdAt}>{moment(m.createdAt)}</time></small></article>)}
          <form method="post" className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); const visibility = new FormData(e.currentTarget).get('visibility') ?? 'public'; replyKey.current ||= crypto.randomUUID(); const status = await mutate('/messages', { body, visibility, idempotencyKey: replyKey.current }); if (status && clearDraftAfterResponse(localStorage, draftStorageKey(userId, id), status)) { setBody(''); replyKey.current = ''; } }}>
            <LongField label="Reply" value={body} onChange={(e) => { setBody(e.target.value); if (userId && id) writeDraft(localStorage, draftStorageKey(userId, id), { body: e.target.value }); }} required maxLength={5000} />
            <div className="flex flex-wrap items-center justify-end gap-2">{staff && <div className="w-44"><Choice hidden label="Visibility" name="visibility" initial="public" options={[['public', 'Public reply'], ['private', 'Private note']]} /></div>}<Button type="submit" disabled={busy}>Send reply</Button></div>
          </form></div></section>
        <section className="desk-panel"><h2>Files</h2><div className="grid gap-4">
          {data.attachments.length > 0 && <ul className="desk-list">{data.attachments.map((a) => <li key={a.id}><a href={`/api/tickets/${id}/attachments/${a.id}?companyId=${company}`}>{a.filename}</a>{staff && <small>{sentenceLabel(a.visibility)}</small>}</li>)}</ul>}
          <TicketAttachment key={id} staff={staff} busy={busy} upload={file=>mutate('/attachments',file)} /></div></section>
      </div>
      <div className="grid gap-4">
        {ticket.sla && <section className="desk-panel"><h2>SLA{ticket.sla.paused ? ' · Paused' : ''}</h2><dl className="desk-facts"><div><dt>Response due</dt><dd>{due(ticket.sla.responseDueAt, ticket.sla.responseBreached)}</dd></div><div><dt>Resolution due</dt><dd>{due(ticket.sla.resolutionDueAt, ticket.sla.resolutionBreached)}</dd></div></dl></section>}
        <section className="desk-panel"><h2>Details</h2>
          {!staff ? <dl className="desk-facts"><div><dt>Assignee</dt><dd><Person id={ticket.assigneeId} name={ticket.assigneeName ?? undefined} /></dd></div><div><dt>Group</dt><dd>{ticket.groupName ?? '—'}</dd></div></dl>
            : <form method="post" key={`${ticket.id}:${ticket.version}`} className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void update(new FormData(event.currentTarget)); }}>
              <Choice label="Status" name="status" value={status} disabled={busy} onChange={setStatus} help={status === 'resolved' ? 'Resolved records the fix. Select Closed to finish the ticket.' : undefined} options={statuses.filter((value) => value !== 'cancelled' || canCancel || ticket.status === 'cancelled').map((value) => [value, sentenceLabel(value)] as const)} />
              {canCancel && status === 'cancelled' && <Field label="Cancellation reason" name="cancellationReason" value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={500} pattern={'.*\\S.*'} />}
              <LongField label="Resolution" name="resolution" required={['resolved', 'closed'].includes(status)} defaultValue={ticket.resolution ?? ''} help="The requester can see this. Required to resolve or close." />
              <Choice label="Assignee" name="assigneeId" initial={ticket.assigneeId ?? ''} options={[...(ticket.assigneeId ? [] : [['', 'Unassigned'] as const]), ...options.people.map((p) => [p.id, p.name] as const)]} />
              <Choice label="Group" name="groupId" initial={ticket.groupId ?? ''} options={[...(ticket.groupId ? [] : [['', 'No group'] as const]), ...options.groups.map((g) => [g.id, g.name] as const)]} />
              <div className="grid grid-cols-2 gap-3"><Choice label="Impact" name="impact" initial={String(ticket.impact)} options={levels} /><Choice label="Urgency" name="urgency" initial={String(ticket.urgency)} options={levels} /></div>
              <Button type="submit" disabled={busy}>Save ticket</Button>
            </form>}
        </section>
        {staff && <section className="desk-panel"><h2>Tasks</h2><div className="grid gap-4">
          {data.tasks.length > 0 && <ul className="desk-list">{data.tasks.map((t) => <li key={t.id}><span>{t.title}</span><div className="w-36"><Choice hidden label={`${t.title} status`} value={t.status} disabled={busy} options={['open','in_progress','completed','cancelled'].map((s) => [s, sentenceLabel(s)] as const)} onChange={(next) => void mutate('/tasks', { taskId: t.id, status: next }, 'PATCH')} /></div></li>)}</ul>}
          <div><Button variant="outline" onClick={() => show('task')}>Add task</Button></div></div></section>}
        {(staff || data.links.length + data.children.length > 0) && <section className="desk-panel"><h2>Related tickets</h2><div className="grid gap-4">
          {data.links.length + data.children.length > 0 && <ul className="desk-list">
            {data.links.map((l) => { const other = l.ticketId === id ? l.linkedTicketId : l.ticketId; return <li key={l.id}><Link href={`/tickets/${other}`}>{subjectOf(other)}</Link><small>{sentenceLabel(l.relation)}</small></li>; })}
            {data.children.map((c) => <li key={c.id}><Link href={`/tickets/${c.id}`}>{c.subject}</Link><small>Part of this incident</small></li>)}</ul>}
          {staff && <div><Button variant="outline" disabled={!others.length} onClick={() => show('link')}>Link ticket</Button></div>}</div></section>}
      </div>
    </div>
    <FormPanel small open={panel === 'cancel'} close={() => setPanel('')} title="Cancel this request?" submit="Cancel request" busy={busy} error={error} onSubmit={async (fields) => !!await mutate('', { status: 'cancelled', cancellationReason: fields.get('reason'), version: ticket.version }, 'PATCH')}>
      <Field label="Reason" name="reason" required />
    </FormPanel>
    <FormPanel small open={panel === 'task'} close={() => setPanel('')} title="Add task" submit="Add task" busy={busy} error={error} onSubmit={async (fields) => !!await mutate('/tasks', { title: fields.get('title'), idempotencyKey: crypto.randomUUID() })}>
      <Field label="Task" name="title" required />
    </FormPanel>
    <FormPanel small open={panel === 'link'} close={() => setPanel('')} title="Link ticket" submit="Link ticket" busy={busy} error={error} onSubmit={async (fields) => !!(fields.get('relation') === 'parent'
      ? await mutate('', { majorIncidentId: fields.get('linkedTicketId'), version: ticket.version }, 'PATCH') : await mutate('/links', Object.fromEntries(fields)))}>
      <Choice label="Ticket" name="linkedTicketId" required placeholder="Select a ticket" options={others.map((row) => [row.id, row.subject] as const)} />
      <Choice label="Relation" name="relation" initial="related" options={[['related', 'Related'], ['duplicate', 'Duplicate'], ['parent', 'Part of this major incident']]} />
    </FormPanel>
  </main>;
}
