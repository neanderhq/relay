'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { WorkspaceAccessStatus, useWorkspaceRequest } from '../../components/workspace-session';
import { clearDraft, draftStorageKey, getDraftStorage, readDraft, writeDraft } from '../../lib/drafts.ts';
const inviteRoles = [
  ['requester', 'Employee · submit and track requests'],
  ['approver', 'Approver · review assigned requests'],
  ['technician', 'Technician · work the IT queue'],
  ['it_manager', 'IT manager · manage service operations'],
  ['admin', 'Administrator · manage the workspace'],
] as const;

type Person = { id: string; name: string; email: string; role: string; active: boolean; awaitingInvitation: boolean; canCancelInvitation: boolean; groupId: string | null; managerId: string | null };
type Batch = { id: string; appliedAt: string | null; rows: { row: number; values: string[]; errors: string[] }[] };
export default function PeoplePage() {
  const { request, status, verifyAccess } = useWorkspaceRequest();
  const [directoryKey, setDirectoryKey] = useState('');
  const [directory, setDirectory] = useState<Record<string, string>>({});
  const [company, setCompany] = useState(''); const [people, setPeople] = useState<Person[]>([]); const [groups, setGroups] = useState<{ id: string; name: string; sensitive: boolean }[]>([]);
  const [message, setMessage] = useState(''); const [csv, setCsv] = useState(''); const [batch, setBatch] = useState<Batch | null>(null); const [replacement, setReplacement] = useState('');
  const directoryRequest = useCallback(async (path: string, init?: RequestInit) => {
    const response = await request(path, init);
    // People uses 403 for both missing sessions and insufficient permissions.
    if (response?.status === 403 && !await request('/api/me', { cache: 'no-store' })) return null;
    return response;
  }, [request]);

  const load = useCallback(async (id: string) => {
    const response = await directoryRequest(`/api/people?companyId=${id}`);
    if (!response) return false;
    if (response.status === 403) {
      setCompany('');
      setMessage('People administration access is required.');
      return false;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'Unable to load people.');
    setPeople(data.people);
    setGroups(data.groups);
    return true;
  }, [directoryRequest]);

  useEffect(() => {
    async function openDirectory() {
      const response = await request('/api/me', { cache: 'no-store' });
      if (!response) return;
      if (!response.ok) throw new Error('Unable to check your session.');
      const { user } = await response.json();
      if (!await load(user.companyId)) return;
      const key = draftStorageKey(user.id, `directory:${user.companyId}`);
      setDirectory(readDraft(getDraftStorage('sessionStorage'), key));
      setDirectoryKey(key);
      setCompany(user.companyId);
    }
    void openDirectory().catch((error: Error) => setMessage(error.message));
  }, [load, request]);

  async function post(path: string, body: unknown, method = 'POST') {
    if (!company) return null;
    try {
      const response = await directoryRequest(`/api/people${path}?companyId=${company}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response) return null;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to save');
      setMessage(path === '/invitations'
        ? data.mailConfigured ? 'Saved. The invitation email is queued for delivery.' : 'Invitation saved. Ask the project owner to configure email delivery.'
        : 'Saved.');
      await load(company).catch(() => setMessage('Saved. Unable to refresh the directory.'));
      return data;
    } catch (error) {
      setMessage(String(error));
      return null;
    }
  }

  function saveDirectory(fields: Record<string, string>) {
    writeDraft(getDraftStorage('sessionStorage'), directoryKey, fields);
    setDirectory(fields);
  }

  async function createDirectoryRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const saved = await post('', { type: fields.get('type'), name: fields.get('name'), sensitive: fields.has('sensitive') });
    const current = new FormData(form);
    if (saved && ['type', 'name', 'sensitive'].every((key) => fields.get(key) === current.get(key))) {
      clearDraft(getDraftStorage('sessionStorage'), directoryKey);
      setDirectory({});
    }
  }

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (await post('/invitations', Object.fromEntries(new FormData(form)))) form.reset();
  }
  return <main className="ticketWorkspace"><Link href="/">← Relay workspace</Link><h1>People</h1>{status !== 'active' ? <WorkspaceAccessStatus status={status} retry={verifyAccess} /> : <p role="status">{message || (!company ? 'Loading People…' : '')}</p>}
    {status === 'active' && company && <div className="ticketLayout"><section className="ticketPanel"><h2>Invite a colleague</h2><p>Colleagues receive a personal invitation link that expires in 48 hours.</p><form onSubmit={invite}><label>Email<input name="email" type="email" autoComplete="email" required /></label><label htmlFor="invitation-role">Role</label><select id="invitation-role" name="role">{inviteRoles.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select><button disabled={!company}>Queue invitation</button></form><h2>Employee CSV</h2><p>Headers: email,name,role,department,site,group. Preview records row errors before any employee is created.</p><textarea aria-label="Employee CSV" rows={8} value={csv} onChange={(e) => { setCsv(e.target.value); setBatch(null); }} /><button onClick={async () => { const d = await post('', { type: 'import', csv, idempotencyKey: crypto.randomUUID() }); if (d) setBatch(d.batch); }}>Preview import</button>{batch && <><ul>{batch.rows.map((r) => <li key={r.row}>Row {r.row}: {r.values[0]} — {r.errors.join('; ') || 'Ready'}</li>)}</ul><button disabled={!!batch.appliedAt || !batch.rows.length || batch.rows.some((r) => r.errors.length)} onClick={async () => { const d = await post('', { type: 'apply_import', batchId: batch.id }); if (d) setBatch(d.batch); }}>{batch.appliedAt ? 'Imported' : 'Apply import'}</button></>}<h2>New directory record</h2><form onSubmit={createDirectoryRecord}>
      <label>Type<select name="type" value={directory.type ?? 'department'} onChange={(e) => saveDirectory({ ...directory, type: e.target.value })}><option>department</option><option>site</option><option>group</option></select></label>
      <label>Name<input name="name" required value={directory.name ?? ''} onChange={(e) => saveDirectory({ ...directory, name: e.target.value })} /></label>
      <label><input name="sensitive" type="checkbox" checked={directory.sensitive === 'on'} onChange={(e) => saveDirectory({ ...directory, sensitive: e.target.checked ? 'on' : '' })} />Sensitive group (group technicians and managers only)</label>
      <button>Create</button>
    </form></section><section className="ticketPanel"><h2>Directory</h2><label>Reassign deactivated staff records to<select value={replacement} onChange={(e) => setReplacement(e.target.value)}><option value="">Current administrator</option>{people.filter((p) => p.active && ['admin','it_manager','technician'].includes(p.role)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><ul className="ticketList">{people.map((p) => <li key={p.id}><div><strong>{p.name}</strong><small>{p.email} · {p.role} · {p.awaitingInvitation ? 'Invitation required' : p.active ? 'active' : 'inactive'}</small><label>Manager<select value={p.managerId ?? ''} onChange={(e) => void post(`/${p.id}`, { managerId: e.target.value || null }, 'PATCH')}><option value="">Not assigned</option>{people.filter((q) => q.active && q.id !== p.id).map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select></label><label>Group<select value={p.groupId ?? ''} onChange={(e) => void post(`/${p.id}`, { groupId: e.target.value || null }, 'PATCH')}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}{g.sensitive ? ' (sensitive)' : ''}</option>)}</select></label></div>
      {p.canCancelInvitation && <button onClick={() => void post(`/${p.id}`, { cancelInvitation: true }, 'PATCH')}>Cancel invitation</button>}
      {p.awaitingInvitation && <button onClick={() => void post(`/${p.id}`, { reassignOnly: true, reassignTo: replacement || undefined }, 'PATCH')}>Reassign records</button>}
      {p.active && <button onClick={() => void post(`/${p.id}`, { active: false, reassignTo: replacement || undefined }, 'PATCH')}>Deactivate and reassign</button>}</li>)}</ul></section></div></main>;
}
