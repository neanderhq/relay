'use client';
import { sentenceLabel } from '../../../lib/labels.ts';
import Link from 'next/link';
import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import { clearDraftAfterResponse, draftStorageKey, readDraft, writeDraft } from '../../../lib/drafts.ts';
import { hasTicketActionChanges, ticketActionChanges, ticketActionValues, type TicketActionValues } from '../../../lib/tickets/actions.ts';
type Detail = {
  ticket: { id: string; subject: string; description: string; type: string; priority: string; status: string; version: number; impact: number; urgency: number; assigneeId?: string | null; groupId?: string | null; assigneeName?: string | null; groupName?: string | null; sla?: { responseDueAt: string; resolutionDueAt: string; firstResponseAt: string | null; resolvedAt: string | null; responseBreached: boolean; resolutionBreached: boolean; paused: boolean } | null; resolution: string | null };
  messages: { id: string; body: string; visibility: string; createdAt: string }[]; attachments: { id: string; filename: string; visibility: string }[];
  tasks: { id: string; title: string; status: string }[]; links: { id: string; ticketId: string; linkedTicketId: string; relation: string }[]; children: { id: string; subject: string; status: string }[];
};
function SlaSummary({ sla, status }: { sla: NonNullable<Detail['ticket']['sla']>; status: string }) {
  const stopped = Boolean(sla.resolvedAt) || ['resolved', 'closed', 'cancelled'].includes(status);
  const targets = [
    { name: 'Response', completedAt: sla.firstResponseAt, dueAt: sla.responseDueAt, breached: sla.responseBreached },
    { name: 'Resolution', completedAt: status === 'cancelled' ? null : sla.resolvedAt, dueAt: sla.resolutionDueAt, breached: sla.resolutionBreached },
  ];
  return <section aria-label="SLA targets"><h2>SLA</h2>{targets.map((target) => <p key={target.name}>
    {target.completedAt ? <>{target.name} completed <time dateTime={target.completedAt}>{new Date(target.completedAt).toLocaleString()}</time> ({target.breached ? 'breached' : 'target met'})</>
      : stopped ? <>{target.name} not completed · Clock stopped{status === 'cancelled' ? ' (cancelled)' : ''}{target.breached ? ' (breached)' : ''}</>
        : <>{target.name} due <time dateTime={target.dueAt}>{new Date(target.dueAt).toLocaleString()}</time> ({target.breached ? 'breached' : 'on track'}) · Clock {sla.paused ? 'paused' : 'running'}</>}
  </p>)}</section>;
}

function StaffStatusFields({ ticket, busy, status, reason, onEdit }: { ticket: Detail['ticket']; busy: boolean; status: string; reason: string; onEdit: (values: Partial<TicketActionValues>) => void }) {
  const canCancel = ticket.type === 'service_request' && ['open', 'in_progress', 'pending', 'reopened'].includes(ticket.status);
  const statuses = ['open', 'in_progress', 'pending', 'resolved', 'closed', 'reopened', 'cancelled'];

  function changeStatus(nextStatus: string) {
    if (status === 'cancelled' && nextStatus !== 'cancelled' && reason) {
      if (!window.confirm('Discard the cancellation reason and change status?')) return;
      onEdit({ status: nextStatus, cancellationReason: '' });
      return;
    }
    onEdit({ status: nextStatus });
  }

  return <>
    <label>Status<select name="status" value={status} disabled={busy} aria-describedby={['ticket-status-help', ticket.status === 'resolved' && 'ticket-close-next', canCancel && 'ticket-cancellation-help'].filter(Boolean).join(' ')} onChange={(event) => changeStatus(event.target.value)}>
      {statuses.filter((option) => option !== 'cancelled' || canCancel || ticket.status === 'cancelled').map((option) => <option key={option} value={option}>{sentenceLabel(option)}</option>)}
    </select></label>
    {canCancel && <p id="ticket-cancellation-help">Select Cancelled to enter a required cancellation reason.</p>}
    {canCancel && status === 'cancelled' && <label>Cancellation reason<input name="cancellationReason" value={reason} onChange={(event) => onEdit({ cancellationReason: event.target.value })} required maxLength={500} pattern={'.*\\S.*'} disabled={busy} /></label>}
    <p>For dated priority context, add a private note in Conversation.</p>
  </>;
}

export default function TicketDetail({ params }: { params: Promise<{ ticketId: string }> }) {
  const [id, setId] = useState(''); const [company, setCompany] = useState(''); const [userId, setUserId] = useState(''); const [staff, setStaff] = useState(false); const [data, setData] = useState<Detail | null>(null); const [message, setMessage] = useState(''); const [body, setBody] = useState(''); const [busy, setBusy] = useState(false); const replyKey = useRef('');
  const [options, setOptions] = useState<{ people: { id: string; name: string }[]; groups: { id: string; name: string }[] }>({ people: [], groups: [] });
  const [replyMessage, setReplyMessage] = useState('');
  const [actions, setActions] = useState<{ values: TicketActionValues; baseline: Detail['ticket'] } | null>(null);
  // These two optional inputs have always started blank (omit / keep on submit).
  const actionValues = actions?.values ?? (data ? { ...ticketActionValues(data.ticket), cancellationReason: '', majorIncidentId: '' } : null);
  const pendingChanges = !!(data && actionValues && hasTicketActionChanges(actionValues, actions?.baseline ?? data.ticket));
  function editActions(values: Partial<TicketActionValues>) {
    // A reply refresh must not advance the version belonging to unsaved edits.
    if (actionValues && data) setActions({ values: { ...actionValues, ...values }, baseline: actions?.baseline ?? data.ticket });
  }
  function editAction(e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) { editActions({ [e.target.name]: e.target.value }); }
  async function load(ticket: string, company: string) { const r = await fetch(`/api/tickets/${ticket}?companyId=${company}`); const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Unable to refresh ticket.'); setData(d); }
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
            const response = await fetch(`/api/tickets/options?companyId=${user.companyId}`);
            if (!response.ok) throw new Error('Unable to load assignment options.');
            setOptions(await response.json());
          }
        } finally {
          await load(ticketId, user.companyId);
        }
      } catch (error) {
        setMessage(String(error));
      }
    })();
  }, [params]);
  async function mutate(path: string, value: unknown, method = 'POST') {
    setBusy(true); setMessage(''); setReplyMessage('');
    const reply = path === '/messages';
    const ticketUpdate = path === '' && method === 'PATCH';
    const feedback = reply ? setReplyMessage : setMessage;
    let success = reply ? ((value as { visibility: string }).visibility === 'private' ? 'Private note saved.' : 'Public reply saved.') : 'Saved.';
    try {
      const multipart = value instanceof FormData;
      const r = await fetch(`/api/tickets/${id}${path}?companyId=${company}`, { method, headers: multipart ? undefined : { 'content-type': 'application/json' }, body: multipart ? value : JSON.stringify(value) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Unable to save.');
      if (ticketUpdate) {
        success = `Saved as ${sentenceLabel(d.ticket.status)}.`;
        // PATCH confirms the saved fields even if the subsequent detail GET fails.
        const ticket = d.ticket as Detail['ticket'];
        setData((current) => current && ({ ...current, ticket: { ...current.ticket, ...ticket,
          assigneeName: ticket.assigneeId ? options.people.find((person) => person.id === ticket.assigneeId)?.name ?? (ticket.assigneeId === current.ticket.assigneeId ? current.ticket.assigneeName : ticket.assigneeId) : null,
          groupName: ticket.groupId ? options.groups.find((group) => group.id === ticket.groupId)?.name ?? (ticket.groupId === current.ticket.groupId ? current.ticket.groupName : ticket.groupId) : null,
        } }));
        setActions(null);
      }
      feedback(success);
      try { await load(id, company); }
      catch { feedback(`${success} The latest ticket details could not be refreshed. Reload to view them.`); }
      return r.status;
    } catch (e) { feedback(String(e)); return false; } finally { setBusy(false); }
  }
  async function update(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (actionValues) await mutate('', { ...ticketActionChanges(actionValues), version: actions?.baseline.version ?? data?.ticket.version }, 'PATCH');
  }
  return <main className="ticketWorkspace"><Link href="/tickets">← Tickets</Link><p role="status">{message}</p>{data && <><h1>{data.ticket.subject}</h1><p>{data.ticket.type} · {data.ticket.priority} · {sentenceLabel(data.ticket.status)}</p><section className="ticketPanel"><p>Assignee: {data.ticket.assigneeName ?? 'Unassigned'} · Group: {data.ticket.groupName ?? 'No group'}</p>{data.ticket.sla ? <SlaSummary sla={data.ticket.sla} status={data.ticket.status} /> : <p>No SLA policy snapshot is attached to this ticket.</p>}</section><div className="ticketLayout"><section className="ticketPanel"><p>{data.ticket.description}</p>{data.ticket.resolution && <p><strong>Current resolution summary</strong><br />{data.ticket.resolution}</p>}<h2>Conversation</h2>{data.messages.map((m) => <article key={m.id}><p>{m.body}</p><small>{m.visibility === 'private' ? 'Private IT note' : 'Public reply'} · <time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleString()}</time></small></article>)}<form onSubmit={async (e) => { e.preventDefault(); const visibility = new FormData(e.currentTarget).get('visibility') ?? 'public'; replyKey.current ||= crypto.randomUUID(); const status = await mutate('/messages', { body, visibility, idempotencyKey: replyKey.current }); if (status && clearDraftAfterResponse(localStorage, draftStorageKey(userId, id), status)) { setBody(''); replyKey.current = ''; } }}><label>Reply<textarea disabled={busy} value={body} onChange={(e) => { setBody(e.target.value); if (userId && id) writeDraft(localStorage, draftStorageKey(userId, id), { body: e.target.value }); }} required maxLength={5000} /></label>{staff && <label>Visibility<select name="visibility" disabled={busy}><option value="public">Public reply</option><option value="private">Private note</option></select></label>}<button data-action="primary" disabled={busy}>Send reply</button><p role="status" aria-live="polite" aria-atomic="true">{replyMessage}</p></form><h2>Files</h2><ul>{data.attachments.map((a) => <li key={a.id}><a href={`/api/tickets/${id}/attachments/${a.id}?companyId=${company}`}>{a.filename}</a> · {a.visibility}</li>)}</ul><form onSubmit={async (e) => { e.preventDefault(); const form = e.currentTarget; if (await mutate('/attachments', new FormData(form))) form.reset(); }}><label>File (up to 25 MB)<input name="file" type="file" required /></label>{staff && <label>Visibility<select name="visibility" disabled={busy}><option value="public">Public</option><option value="private">Private</option></select></label>}<button disabled={busy}>Upload file</button></form>{data.children.length > 0 && <><h2>Visible child incidents</h2><ul>{data.children.map((c) => <li key={c.id}><Link href={`/tickets/${c.id}`}>{c.subject}</Link> · {c.status}</li>)}</ul></>}<h2>Related tickets</h2><ul>{data.links.map((l) => <li key={l.id}><Link href={`/tickets/${l.ticketId === id ? l.linkedTicketId : l.ticketId}`}>{l.relation}</Link></li>)}</ul></section><section className="ticketPanel"><h2>Actions</h2>{staff && <p role="status" aria-live="polite" aria-atomic="true">{pendingChanges ? 'Unsaved ticket changes — select Save ticket to apply.' : ''}</p>}{staff ? <form onSubmit={update}>
    <StaffStatusFields ticket={data.ticket} busy={busy} status={actionValues?.status ?? data.ticket.status} reason={actionValues?.cancellationReason ?? ''} onEdit={editActions} />
    <p id="ticket-status-help">Resolved records the fix and leaves the ticket awaiting closure. Closed completes the ticket. Both require resolution details.</p>
    {data.ticket.status === 'resolved' && <p id="ticket-close-next">To close this ticket, select Closed and save.</p>}
    {['impact','urgency'].map((name) => <label key={name}>{sentenceLabel(name)}<select name={name} disabled={busy} onChange={editAction} value={actionValues?.[name as 'impact' | 'urgency']} >{[1,2,3,4].map((n) => <option key={n}>{n}</option>)}</select></label>)}
      {(!data.ticket.groupId || !data.ticket.assigneeId) && <p>Choose any missing assignments below, then select Save ticket.</p>}
      <label>Assignee<select name="assigneeId" disabled={busy} onChange={editAction} value={actionValues?.assigneeId ?? ''} aria-describedby={data.ticket.assigneeId ? undefined : 'ticket-assignee-help'}>
        <option value="">{data.ticket.assigneeId ? 'Keep current assignee' : 'Unassigned'}</option>
        {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      {!data.ticket.assigneeId && <p id="ticket-assignee-help">Choose the person who will work on this ticket.</p>}
      <label>Group<select name="groupId" disabled={busy} onChange={editAction} value={actionValues?.groupId ?? ''} aria-describedby={data.ticket.groupId ? undefined : 'ticket-group-help'}>
        <option value="">{data.ticket.groupId ? 'Keep current group' : 'No group'}</option>
        {options.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
      </select></label>
      {!data.ticket.groupId && <p id="ticket-group-help">Choose the team queue for this ticket.</p>}
    <p id="resolution-summary-help">
      Saving an edit replaces the current summary. The ticket requester can see it.
      For a dated update in Conversation, use a private note for IT staff only or a public reply the requester can see.
    </p>
    <label>Current resolution summary<textarea name="resolution" disabled={busy} onChange={editAction} value={actionValues?.resolution ?? ''} aria-describedby="resolution-summary-help" /></label>
    <label>Major incident ID<input name="majorIncidentId" disabled={busy} onChange={editAction} value={actionValues?.majorIncidentId ?? ''} placeholder="Parent incident ID" /></label><button disabled={busy}>Save ticket</button></form> : <>{['resolved','closed'].includes(data.ticket.status) && <button disabled={busy} onClick={() => void mutate('', { status: 'reopened', version: data.ticket.version }, 'PATCH')}>Reopen</button>}{data.ticket.type === 'service_request' && ['open','in_progress','pending','reopened'].includes(data.ticket.status) && <form onSubmit={async (e) => { e.preventDefault(); await mutate('', { status: 'cancelled', cancellationReason: new FormData(e.currentTarget).get('reason'), version: data.ticket.version }, 'PATCH'); }}><label>Cancellation reason<input name="reason" required /></label><button disabled={busy}>Cancel request</button></form>}</>}{staff && <><h2>Tasks</h2><ul>{data.tasks.map((t) => <li key={t.id}>{t.title}<select aria-label={`${t.title} status`} value={t.status} disabled={busy} onChange={(e) => void mutate('/tasks', { taskId: t.id, status: e.target.value }, 'PATCH')}>{['open','in_progress','completed','cancelled'].map((s) => <option key={s}>{s}</option>)}</select></li>)}</ul><form onSubmit={async (e) => { e.preventDefault(); const form = e.currentTarget; if (await mutate('/tasks', { title: new FormData(form).get('title'), idempotencyKey: crypto.randomUUID() })) form.reset(); }}><label>New task<input name="title" required /></label><button disabled={busy}>Add task</button></form><h2>Link a ticket</h2><form onSubmit={async (e) => { e.preventDefault(); await mutate('/links', Object.fromEntries(new FormData(e.currentTarget))); }}><label>Ticket ID<input name="linkedTicketId" required /></label><label>Relation<select name="relation"><option>related</option><option>duplicate</option></select></label><button disabled={busy}>Link</button></form></>}</section></div></>}</main>;
}
