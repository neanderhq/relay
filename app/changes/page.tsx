'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type ChangeType = 'standard' | 'normal' | 'emergency';
type ChangeTemplate = { id: string; name: string; type: ChangeType; risk: number; implementationPlan: string; testPlan: string; rollbackPlan: string };
type Change = { id: string; number: string; title: string; description: string; type: ChangeType; status: string; version: number; requesterId: string; ownerId: string | null; outcome: string | null };
type Person = { id: string; name: string; role: Role };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];
const approvers: Role[] = ['admin', 'it_manager'];

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `Request failed (${response.status})`), { status: response.status });
  return data;
}

export default function ChangesPage() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [rows, setRows] = useState<Change[]>([]);
  const [templates, setTemplates] = useState<ChangeTemplate[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { user } = await readJson(await fetch('/api/me')) as Me;
      setMe(user);
      const [changeData, peopleData] = await Promise.all([
        readJson(await fetch(`/api/changes?companyId=${encodeURIComponent(user.companyId)}`)),
        readJson(await fetch(`/api/people/directory?companyId=${encodeURIComponent(user.companyId)}`)),
      ]);
      setRows(changeData.changes ?? []);
      setTemplates(changeData.templates ?? []);
      setPeople((peopleData.people ?? []) as Person[]);
      setTemplateId((current) => current || changeData.templates?.[0]?.id || '');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load changes.');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(url: string, method: string, body: Record<string, unknown>, success: string) {
    setBusy(true); setMessage('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success);
      await load();
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      setMessage(status === 409 ? `Conflict: ${error instanceof Error ? error.message : 'This change was updated by someone else. Reload and try again.'}` : error instanceof Error ? error.message : 'Unable to save the change.');
    } finally { setBusy(false); }
  }

  async function createTemplate(form: FormData) {
    if (!me) return;
    await submit(`/api/changes?companyId=${encodeURIComponent(me.companyId)}`, 'POST', {
      kind: 'template', name: form.get('name'), type: form.get('type'), risk: Number(form.get('risk')),
      implementationPlan: form.get('implementationPlan'), testPlan: form.get('testPlan'), rollbackPlan: form.get('rollbackPlan'),
    }, 'Template saved.');
  }

  async function createChange(form: FormData) {
    if (!me) return;
    const selected = templates.find((template) => template.id === String(form.get('templateId')));
    if (!selected) { setMessage('Create or select a change template first.'); return; }
    await submit(`/api/changes?companyId=${encodeURIComponent(me.companyId)}`, 'POST', {
      templateId: selected.id, number: form.get('number'), title: form.get('title'), description: form.get('description'), ownerId: form.get('ownerId') || undefined,
    }, 'Change created from template.');
  }

  async function transition(change: Change, status: string, outcome?: string, emergencyReviewed?: boolean) {
    if (!me) return;
    await submit(`/api/changes/${change.id}?companyId=${encodeURIComponent(me.companyId)}`, 'PATCH', { version: change.version, status, ...(outcome ? { outcome } : {}), ...(emergencyReviewed ? { emergencyReviewed: true } : {}) }, `Change ${change.number} moved to ${status.replaceAll('_', ' ')}.`);
  }

  const isStaff = !!me && staff.includes(me.role);
  const canApprove = !!me && approvers.includes(me.role);
  const changeTransitions: Record<string, string[]> = {
    draft: ['pending_approval'], approved: ['scheduled'], scheduled: ['implementing'],
    implementing: ['completed', 'failed', 'rolled_back'],
  };

  return <main className="ticketWorkspace"><Link href="/">← Neander IT Service Desk workspace</Link>
    <h1>Changes</h1>
    <p>Plan standard, normal, and emergency changes with approval states and rollback plans.</p>
    {message && <p role="status" aria-live="polite">{message}</p>}

    {isStaff && <>
      <section className="ticketPanel" aria-labelledby="new-change-heading">
        <h2 id="new-change-heading">Create a change from a template</h2>
        {templates.length === 0 && <p>No templates yet. Create one below to get started.</p>}
        <form action={createChange}>
          <label>Template <select name="templateId" value={templateId} onChange={(event) => setTemplateId(event.target.value)} required>
            <option value="" disabled>Select a template</option>
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.type})</option>)}
          </select></label>
          <label>Change number <input name="number" required /></label>
          <label>Title <input name="title" required /></label>
          <label>Description <textarea name="description" required /></label>
          <label>Owner <select name="ownerId" defaultValue=""><option value="">Me</option>{people.filter((person) => staff.includes(person.role) && person.id !== me?.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
          <button disabled={busy || !templates.length}>Create change</button>
        </form>
      </section>

      <details className="ticketPanel">
        <summary>Create a reusable template</summary>
        <form action={createTemplate}>
          <label>Template name <input name="name" required /></label>
          <label>Type <select name="type" defaultValue="standard"><option value="standard">Standard</option><option value="normal">Normal</option><option value="emergency">Emergency</option></select></label>
          <label>Risk (1–5) <input name="risk" type="number" min="1" max="5" defaultValue="2" required /></label>
          <label>Implementation plan <textarea name="implementationPlan" required /></label>
          <label>Test plan <textarea name="testPlan" required /></label>
          <label>Rollback plan <textarea name="rollbackPlan" required /></label>
          <button disabled={busy}>Save template</button>
        </form>
      </details>
    </>}

    <section className="ticketPanel" aria-labelledby="change-list-heading">
      <h2 id="change-list-heading">Change requests</h2>
      {rows.length === 0 ? <p>No change requests found.</p> : <ul>{rows.map((change) => {
        const canDecide = canApprove && change.status === 'pending_approval' && change.requesterId !== me?.id && change.ownerId !== me?.id && (change.type !== 'emergency' || me?.role === 'admin');
        const transitions = changeTransitions[change.status] ?? [];
        return <li key={change.id}>
          <h3>{change.number}: {change.title}</h3>
          <p>{change.type} · {change.status.replaceAll('_', ' ')} · version {change.version}</p>
          <p>Requested by {people.find((person) => person.id === change.requesterId)?.name ?? 'Unknown user'} · Owner {people.find((person) => person.id === change.ownerId)?.name ?? 'Unknown user'}</p>
          {canDecide && <div>
            <button disabled={busy} onClick={() => void submit(`/api/changes/${change.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { decision: 'approved', version: change.version }, 'Change approved.')}>Approve</button>{' '}
            <button disabled={busy} onClick={() => void submit(`/api/changes/${change.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { decision: 'rejected', version: change.version }, 'Change rejected.')}>Reject</button>
          </div>}
          {isStaff && (transitions.length > 0 || !['completed', 'failed', 'rolled_back', 'cancelled'].includes(change.status)) && <form onSubmit={(event) => {
            event.preventDefault(); const form = new FormData(event.currentTarget); const status = String(form.get('status')); const outcome = String(form.get('outcome') ?? '');
            if (['failed', 'rolled_back'].includes(status) && !outcome.trim()) { setMessage('Enter a documented outcome before marking this change failed or rolled back.'); return; }
            void transition(change, status, outcome, form.get('emergencyReviewed') === 'on');
          }}>
            <label>Status <select name="status" defaultValue={transitions[0] ?? 'cancelled'}>
              {transitions.map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}
              {!['completed', 'failed', 'rolled_back', 'cancelled'].includes(change.status) && <option value="cancelled">cancelled</option>}
            </select></label>
            {['failed', 'rolled_back'].some((status) => transitions.includes(status)) && <label>Outcome (required for failed or rolled back) <input name="outcome" /></label>}
            {change.type === 'emergency' && change.status === 'implementing' && <label><input type="checkbox" name="emergencyReviewed" /> Post-implementation review recorded</label>}
            <button disabled={busy}>Update status</button>
          </form>}
        </li>;
      })}</ul>}
    </section>
  </main>;
}
