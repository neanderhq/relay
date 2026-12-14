'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useWorkspaceRequest, WorkspaceSignIn } from '../../components/workspace-session';
const inviteRoles = [
  ['requester', 'Employee · submit and track requests'],
  ['approver', 'Approver · review assigned requests'],
  ['technician', 'Technician · work the IT queue'],
  ['it_manager', 'IT manager · manage service operations'],
  ['admin', 'Administrator · manage the workspace'],
] as const;

type Person = { id: string; name: string; email: string; role: string; active: boolean; groupId: string | null; managerId: string | null };
type Batch = { id: string; appliedAt: string | null; rows: { row: number; values: string[]; errors: string[] }[] };
export default function PeoplePage() {
  const [company, setCompany] = useState(''); const [people, setPeople] = useState<Person[]>([]); const [groups, setGroups] = useState<{ id: string; name: string; sensitive: boolean }[]>([]);
  const [message, setMessage] = useState(''); const [csv, setCsv] = useState(''); const [batch, setBatch] = useState<Batch | null>(null); const [replacement, setReplacement] = useState('');
  const { request, signedOut } = useWorkspaceRequest(true);

  const load = useCallback(async (id: string) => {
    const response = await request(`/api/people?companyId=${id}`);
    if (!response) return false;
    const data = await response.json();
    if (!response.ok) {
      setMessage(data.error ?? 'Unable to load people.');
      return false;
    }
    setPeople(data.people);
    setGroups(data.groups);
    return true;
  }, [request]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await request('/api/me', { cache: 'no-store' });
        if (!response) return;
        if (!response.ok) throw new Error('Unable to check your session.');
        const { user } = await response.json();
        if (await load(user.companyId)) setCompany(user.companyId);
      } catch (error) {
        setMessage(String(error));
      }
    })();
  }, [load, request]);

  async function post(path: string, body: unknown, method = 'POST') {
    try {
      const response = await request(`/api/people${path}?companyId=${company}`, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response) return null;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to save');
      setMessage(path === '/invitations'
        ? data.mailConfigured ? 'Saved. The invitation email is queued for delivery.' : 'Invitation saved. Ask the project owner to configure email delivery.'
        : 'Saved.');
      await load(company);
      return data;
    } catch (error) {
      setMessage(String(error));
      return null;
    }
  }
  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (await post('/invitations', Object.fromEntries(new FormData(form)))) form.reset();
  }
  return <main className="ticketWorkspace"><Link href="/">← Relay workspace</Link><h1>People</h1>
    {signedOut ? <WorkspaceSignIn /> : <p role="status">{message || (!company ? 'Loading people…' : '')}</p>}
    {!signedOut && company && <div className="ticketLayout"><section className="ticketPanel"><h2>Invite a colleague</h2><p>Colleagues receive a personal invitation link that expires in 48 hours.</p><form onSubmit={invite}><label>Email<input name="email" type="email" autoComplete="email" required /></label><label htmlFor="invitation-role">Role</label><select id="invitation-role" name="role">{inviteRoles.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select><button disabled={!company}>Queue invitation</button></form><h2>Employee CSV</h2><p>Headers: email,name,role,department,site,group. Preview records row errors before any employee is created.</p><textarea aria-label="Employee CSV" rows={8} value={csv} onChange={(e) => { setCsv(e.target.value); setBatch(null); }} /><button onClick={async () => { const d = await post('', { type: 'import', csv, idempotencyKey: crypto.randomUUID() }); if (d) setBatch(d.batch); }}>Preview import</button>{batch && <><ul>{batch.rows.map((r) => <li key={r.row}>Row {r.row}: {r.values[0]} — {r.errors.join('; ') || 'Ready'}</li>)}</ul><button disabled={!!batch.appliedAt || !batch.rows.length || batch.rows.some((r) => r.errors.length)} onClick={async () => { const d = await post('', { type: 'apply_import', batchId: batch.id }); if (d) setBatch(d.batch); }}>{batch.appliedAt ? 'Imported' : 'Apply import'}</button></>}<h2>New directory record</h2><form onSubmit={async (e) => { e.preventDefault(); const f = new FormData(e.currentTarget); await post('', { type: f.get('type'), name: f.get('name'), sensitive: f.get('sensitive') === 'on' }); }}><label>Type<select name="type"><option>department</option><option>site</option><option>group</option></select></label><label>Name<input name="name" required /></label><label><input name="sensitive" type="checkbox" />Sensitive group (group technicians and managers only)</label><button>Create</button></form></section><section className="ticketPanel"><h2>Directory</h2><label>Reassign deactivated staff records to<select value={replacement} onChange={(e) => setReplacement(e.target.value)}><option value="">Current administrator</option>{people.filter((p) => p.active && ['admin','it_manager','technician'].includes(p.role)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><ul className="ticketList">{people.map((p) => <li key={p.id}><div><strong>{p.name}</strong><small>{p.email} · {p.role} · {p.active ? 'active' : 'inactive'}</small><label>Manager<select value={p.managerId ?? ''} onChange={(e) => void post(`/${p.id}`, { managerId: e.target.value || null }, 'PATCH')}><option value="">Not assigned</option>{people.filter((q) => q.active && q.id !== p.id).map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select></label><label>Group<select value={p.groupId ?? ''} onChange={(e) => void post(`/${p.id}`, { groupId: e.target.value || null }, 'PATCH')}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}{g.sensitive ? ' (sensitive)' : ''}</option>)}</select></label></div>{p.active && <button onClick={() => void post(`/${p.id}`, { active: false, reassignTo: replacement || undefined }, 'PATCH')}>Deactivate and reassign</button>}</li>)}</ul></section></div>}
  </main>;
}
