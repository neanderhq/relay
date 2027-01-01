'use client';
import { sentenceLabel } from '../../../lib/labels.ts';
import { useEffect, useState } from 'react';
import { Choice, errorMessage, Field, FormPanel, moment, Notice, Status } from '../../../components/desk';
import { Button } from '../../../components/ui/button';
import { PageHeader } from '../../house/page-header';
type Detail = { request: { requesterId: string; itemType: string; status: string; revision: number; formData: Record<string, string> }; approvals: { id: string; approverId: string | null; approverName?: string; decisionBy?: string | null; decisionByName?: string; stage: string; decision: string }[]; tasks: { id: string; title: string; status: string }[]; history: { id: string; action: string; actorName?: string; createdAt: string }[] };
export default function CatalogRequestPage({ params }: { params: Promise<{ requestId: string }> }) {
  const [id, setId] = useState(''); const [company, setCompany] = useState(''); const [actor, setActor] = useState(''); const [role, setRole] = useState(''); const [data, setData] = useState<Detail | null>(null); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false); const [panel, setPanel] = useState(''); const [error, setError] = useState(''); const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const staff = ['admin','it_manager','technician'].includes(role);
  async function load(id: string, company: string) { const r = await fetch(`/api/catalog/${id}?companyId=${company}`); const d = await r.json(); if (!r.ok) { setError(d.error); return; } setData(d); }
  useEffect(() => { void (async () => { try { const { requestId } = await params; const r = await fetch('/api/me'); const d = await r.json(); if (!r.ok) throw new Error('Sign in to view this request.'); setId(requestId); setCompany(d.user.companyId); setActor(d.user.id); setRole(d.user.role); await load(requestId,d.user.companyId); if (['admin','it_manager','technician'].includes(d.user.role)) { const p = await fetch(`/api/catalog/approvers?companyId=${d.user.companyId}`).then((r) => r.json()); setPeople(p.people ?? []); } } catch (e) { setError(errorMessage(e, 'Unable to load the request.')); } })(); }, [params]);
  async function mutate(path: string, body: unknown, method = 'POST') { setBusy(true); setError(''); setMessage(''); try { const r = await fetch(`/api/catalog/${id}${path}?companyId=${company}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const d = await r.json(); if (!r.ok) throw new Error(d.error); await load(id,company); setMessage('Saved.'); return true; } catch (e) { setError(errorMessage(e, 'Unable to save.')); return false; } finally { setBusy(false); } }
  const request = data?.request, mine = actor === request?.requesterId, closed = ['cancelled', 'fulfilled'].includes(request?.status ?? '');
  const canEdit = !!request && (staff || mine) && !closed;
  const taskStates = ['open','in_progress','completed','cancelled'].map((s) => [s, sentenceLabel(s)] as const);
  // The manager decides first, and nobody decides both steps.
  const approvals = [...(data?.approvals ?? [])].sort((a, b) => Number(a.stage !== 'manager') - Number(b.stage !== 'manager'));
  const managerApproved = approvals.some((a) => a.stage === 'manager' && a.decision === 'approved');
  const working = ['approved','in_fulfillment'].includes(request?.status ?? '');
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  const notice = <Notice>{message || (!panel && error)}</Notice>;
  if (!data || !request) return <main className="desk">{notice}</main>;
  return <main className="desk">
    <PageHeader title={sentenceLabel(request.itemType) + ' request'} status={<Status value={request.status} />}>
      {canEdit && <><Button variant="outline" onClick={() => show('cancel')}>Cancel request</Button><Button variant="outline" onClick={() => show('edit')}>Edit</Button></>}
      {staff && working && <Button disabled={busy || !data.tasks.length || data.tasks.some((t) => t.status !== 'completed')} onClick={() => void mutate('', { action: 'fulfill', revision: request.revision }, 'PATCH')}>Mark fulfilled</Button>}
    </PageHeader>
    {notice}
    <div className="desk-ticket">
      <div className="grid gap-4">
        <section className="desk-panel"><h2>Details</h2><dl className="desk-facts">{Object.entries(request.formData).map(([key, value]) => <div key={key}><dt>{sentenceLabel(key)}</dt><dd>{value || '—'}</dd></div>)}</dl></section>
        <section className="desk-panel"><h2>Tasks</h2><div className="grid gap-4">
          {data.tasks.length > 0 ? <ul className="desk-list">{data.tasks.map((t) => <li key={t.id}><span>{t.title}</span>{staff ? <div className="w-40"><Choice hidden label={t.title + ' status'} value={t.status} disabled={busy || !working} options={taskStates} onChange={(next) => void mutate('/tasks', { taskId: t.id, status: next }, 'PATCH')} /></div> : <Status value={t.status} />}</li>)}</ul>
            : <p className="text-sm text-muted-foreground">Tasks start once both approvals are in.</p>}
          {staff && working && <div><Button variant="outline" onClick={() => show('task')}>Add task</Button></div>}</div></section>
      </div>
      <div className="grid gap-4">
        <section className="desk-panel"><h2>Approvals</h2><ul className="desk-list">{approvals.map((a) => <li key={a.id}><span className="grid"><strong className="font-medium">{sentenceLabel(a.stage)}</strong><small>{a.decisionByName ? `Decided by ${a.decisionByName}` : a.approverName ?? 'Unknown user'}</small></span><Status value={a.decision} />
          {a.decision === 'pending' && request.status === 'pending_approval' && <div className="flex w-full flex-wrap gap-2">
            {a.stage !== 'manager' && !managerApproved && <small className="w-full">Starts after the manager approves.</small>}
            {a.approverId && !mine && (a.stage === 'manager' || managerApproved) && !approvals.some((step) => step.decisionBy === actor) && (actor === a.approverId || role === 'admin') && <Button variant="outline" disabled={busy} onClick={() => show('decide:' + a.stage)}>Decide</Button>}
            {['admin','it_manager'].includes(role) && a.approverId !== actor && <Button variant="outline" disabled={busy} onClick={() => show('reassign:' + a.stage)}>Reassign</Button>}</div>}</li>)}</ul></section>
        {data.history.length > 0 && <section className="desk-panel"><h2>History</h2><ol className="desk-list">{data.history.map((h) => <li key={h.id}><span className="grid">{sentenceLabel(h.action.replace(/^catalog\./, '').replaceAll('.', ' '))}<small>{h.actorName ?? 'Unknown user'}</small></span><time dateTime={h.createdAt}>{moment(h.createdAt)}</time></li>)}</ol></section>}
      </div>
    </div>
    <FormPanel open={panel === 'edit'} close={() => setPanel('')} title="Edit request" description="Both approvals start again after a change." submit="Save and ask again" busy={busy} error={error} onSubmit={(fields) => mutate('', { formData: Object.fromEntries(fields), revision: request.revision }, 'PATCH')}>
      {Object.entries(request.formData).map(([key, value]) => <Field key={key} label={sentenceLabel(key)} name={key} defaultValue={value} required />)}
    </FormPanel>
    <FormPanel small open={panel === 'cancel'} close={() => setPanel('')} title="Cancel this request?" submit="Cancel request" busy={busy} error={error} onSubmit={(fields) => mutate('', { action: 'cancel', reason: fields.get('reason') }, 'PATCH')}>
      <Field label="Reason" name="reason" required />
    </FormPanel>
    <FormPanel small open={panel === 'task'} close={() => setPanel('')} title="Add task" submit="Add task" busy={busy} error={error} onSubmit={(fields) => mutate('/tasks', { title: fields.get('title'), idempotencyKey: crypto.randomUUID() })}>
      <Field label="Task" name="title" required />
    </FormPanel>
    {data.approvals.map((a) => <div key={a.id} hidden>
      <FormPanel small open={panel === 'decide:' + a.stage} close={() => setPanel('')} title={sentenceLabel(a.stage) + ' approval'} submit="Save decision" busy={busy} error={error} onSubmit={(fields) => mutate('/approvals', { stage: a.stage, decision: fields.get('decision'), comment: fields.get('comment'), revision: request.revision, idempotencyKey: `${id}:${a.stage}:${request.revision}:${fields.get('decision')}` })}>
        <Choice label="Decision" name="decision" initial="approved" options={[['approved', 'Approve'], ['rejected', 'Reject']]} /><Field label="Comment" name="comment" />
      </FormPanel>
      <FormPanel small open={panel === 'reassign:' + a.stage} close={() => setPanel('')} title="Reassign approval" submit="Reassign" busy={busy} error={error} onSubmit={(fields) => mutate('/approvals', { action: 'reassign', stage: a.stage, approverId: fields.get('approverId') })}>
        <Choice label="Approver" name="approverId" required placeholder="Select a person" options={people.filter((p) => p.id !== a.approverId && p.id !== request.requesterId && p.id !== actor).map((p) => [p.id, p.name] as const)} />
        <p className="text-sm text-muted-foreground">Has an approver left the company? <Button type="button" variant="link" className="h-auto p-0" disabled={busy} onClick={() => void mutate('/approvals', { action: 'repair_inactive' }).then((saved) => { if (saved) setPanel(''); })}>Replace inactive approvers</Button></p>
      </FormPanel>
    </div>)}
  </main>;
}
