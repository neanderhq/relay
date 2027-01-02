'use client';

import { useCallback, useEffect, useState } from 'react';
import { Choice, count, errorMessage, Facts, Field, Filter, FormPanel, ListSearch, LongField, MoreMenu, Notice, Person as Owner, readJson, Records, Status, type Option } from '../../components/desk';
import { Button } from '../../components/ui/button';
import { sentenceLabel } from '../../lib/labels.ts';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { RecordDrawer } from '../house/record-drawer';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type ChangeType = 'standard' | 'normal' | 'emergency';
type ChangeTemplate = { id: string; name: string; type: ChangeType; risk: number; implementationPlan: string; testPlan: string; rollbackPlan: string };
type Change = { id: string; number: string; title: string; description: string; type: ChangeType; status: string; version: number; requesterId: string; ownerId: string | null; outcome: string | null; risk: number; implementationPlan: string; testPlan: string; rollbackPlan: string };
type Person = { id: string; name: string; role: Role };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];
const approvers: Role[] = ['admin', 'it_manager'];

const types: Option[] = [['standard', 'Standard'], ['normal', 'Normal'], ['emergency', 'Emergency']];
const risks: Option[] = [['1', '1 · Very low'], ['2', '2 · Low'], ['3', '3 · Medium'], ['4', '4 · High'], ['5', '5 · Very high']];
const finished = ['completed', 'failed', 'rolled_back', 'cancelled'];
const statuses = ['draft', 'pending_approval', 'approved', 'scheduled', 'implementing', ...finished, 'rejected'];

export default function ChangesPage() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [rows, setRows] = useState<Change[]>([]);
  const [templates, setTemplates] = useState<ChangeTemplate[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [message, setMessage] = useState('');
  const [selectedId, setSelectedId] = useState(''); const [opened, setOpened] = useState(false); const [panel, setPanel] = useState(''); const [error, setError] = useState('');
  const [search, setSearch] = useState(''); const [status, setStatus] = useState(''); const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { user } = await readJson(await fetch('/api/me')) as Me;
      setMe(user);
      const [changeData, peopleData] = await Promise.all([
        fetch(`/api/changes?companyId=${encodeURIComponent(user.companyId)}`).then(readJson),
        fetch(`/api/people/directory?companyId=${encodeURIComponent(user.companyId)}`).then(readJson),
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
    setBusy(true); setMessage(''); setError('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success);
      await load();
      return true;
    } catch (cause) {
      setError(errorMessage(cause, 'Unable to save the change.')); return false;
    } finally { setBusy(false); }
  }

  async function createTemplate(form: FormData) {
    if (!me) return false;
    return submit(`/api/changes?companyId=${encodeURIComponent(me.companyId)}`, 'POST', {
      kind: 'template', name: form.get('name'), type: form.get('type'), risk: Number(form.get('risk')),
      implementationPlan: form.get('implementationPlan'), testPlan: form.get('testPlan'), rollbackPlan: form.get('rollbackPlan'),
    }, 'Template saved.');
  }

  async function createChange(form: FormData) {
    if (!me) return false;
    const selected = templates.find((template) => template.id === String(form.get('templateId')));
    if (!selected) { setError('Create or select a change template first.'); return false; }
    return submit(`/api/changes?companyId=${encodeURIComponent(me.companyId)}`, 'POST', {
      templateId: selected.id, number: form.get('number'), title: form.get('title'), description: form.get('description'), ownerId: form.get('ownerId') || undefined,
    }, 'Change created from template.');
  }

  async function transition(change: Change, status: string, outcome?: string, emergencyReviewed?: boolean) {
    if (!me) return false;
    return submit(`/api/changes/${change.id}?companyId=${encodeURIComponent(me.companyId)}`, 'PATCH', { version: change.version, status, ...(outcome ? { outcome } : {}), ...(emergencyReviewed ? { emergencyReviewed: true } : {}) }, `Change ${change.number} moved to ${status.replaceAll('_', ' ')}.`);
  }

  const isStaff = !!me && staff.includes(me.role);
  const canApprove = !!me && approvers.includes(me.role);
  const changeTransitions: Record<string, string[]> = {
    draft: ['pending_approval'], approved: ['scheduled'], scheduled: ['implementing'],
    implementing: ['completed', 'failed', 'rolled_back'],
  };

  const nameOf = (id: string | null) => people.find((person) => person.id === id)?.name ?? 'Unknown user';
  const change = rows.find((row) => row.id === selectedId);
  const moves = !change || finished.includes(change.status) ? [] : [...(changeTransitions[change.status] ?? []), 'cancelled'];
  const canDecide = !!change && canApprove && change.status === 'pending_approval' && change.requesterId !== me?.id && change.ownerId !== me?.id && (change.type !== 'emergency' || me?.role === 'admin');
  const shown = rows.filter((row) => (!status || row.status === status) && `${row.number} ${row.title} ${row.description}`.toLowerCase().includes(search.trim().toLowerCase()));
  function show(value: string) { setError(''); setMessage(''); setPanel(value); }
  const decide = (decision: 'approved' | 'rejected') => void submit(`/api/changes/${change!.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { decision, version: change!.version }, `Change ${decision}.`);

  return <main className="desk">
    <PageHeader title="Changes" metadata="Planned changes with their approval and rollback plan.">{isStaff && <>
      <MoreMenu items={[{ label: 'New template', run: () => show('template') }]} />
      <Button onClick={() => show(templates.length ? 'new' : 'template')}><Plus />New change</Button></>}</PageHeader>
    {!opened && <Notice>{message || (!panel && error)}</Notice>}
    <div data-list-tools="">
      <Filter label="Status" value={status} onChange={setStatus} options={[['', 'All statuses'], ...statuses.map((value) => [value, sentenceLabel(value)] as const)]} />
      <ListSearch label="Search changes" value={search} onChange={setSearch} />
    </div>
    <Records label="Changes" rows={shown} open={(row) => { setMessage(''); setError(''); setSelectedId(row.id); setOpened(true); }}
      empty={rows.length ? 'No changes match. Try another search or filter.' : isStaff ? 'No changes yet. Plan one from a template.' : 'No changes yet.'} columns={[
        { head: count(shown.length, 'change'), cell: (row) => <><span>{row.title}</span><small>{row.number}</small></> },
        { head: 'Status', cell: (row) => <Status value={row.status} /> },
        { head: 'Type', from: 'sm', cell: (row) => sentenceLabel(row.type) },
        { head: 'Owner', from: 'lg', cell: (row) => <Owner id={row.ownerId} name={nameOf(row.ownerId)} /> },
      ]} />

    <RecordDrawer open={opened} close={() => setOpened(false)} title={change?.title ?? 'Change'} saving={busy} footer={change && <>
      {canDecide && <><Button variant="outline" disabled={busy} onClick={() => decide('rejected')}>Reject</Button><Button disabled={busy} onClick={() => decide('approved')}>Approve</Button></>}
      {isStaff && moves.length > 0 && <Button variant={canDecide ? 'outline' : 'default'} disabled={busy} onClick={() => { setNext(moves[0]); show('status'); }}>Update status</Button>}</>}>
      {change && <div className="grid gap-5">
        <Notice>{message || (!panel && error)}</Notice>
        <div className="desk-part"><p>{change.description}</p>
          <Facts items={[['Number', change.number], ['Status', <Status key="status" value={change.status} />], ['Type', sentenceLabel(change.type)], ['Risk', risks.find(([value]) => value === String(change.risk))?.[1] ?? change.risk],
            ['Requested by', <Owner key="requester" id={change.requesterId} name={nameOf(change.requesterId)} />], ['Owner', <Owner key="owner" id={change.ownerId} name={nameOf(change.ownerId)} />]]} /></div>
        {([['Implementation plan', change.implementationPlan], ['Test plan', change.testPlan], ['Rollback plan', change.rollbackPlan]] as const).map(([title, plan]) => plan && <section key={title} className="desk-part"><h3>{title}</h3><p className="whitespace-pre-wrap">{plan}</p></section>)}
        {change.outcome && <section className="desk-part"><h3>Outcome</h3><p className="whitespace-pre-wrap">{change.outcome}</p></section>}
      </div>}
    </RecordDrawer>
    <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New change" submit="Create change" busy={busy} error={error} onSubmit={createChange}>
      <Choice label="Template" name="templateId" required value={templateId} onChange={setTemplateId} options={templates.map((template) => [template.id, template.name] as const)} help="Sets the type, risk and plans." />
      <Field label="Title" name="title" required /><Field label="Number" name="number" required help="Your own reference, such as CHG-7." />
      <LongField label="Description" name="description" required />
      <Choice label="Owner" name="ownerId" options={[['', 'Me'], ...people.filter((person) => staff.includes(person.role) && person.id !== me?.id).map((person) => [person.id, person.name] as const)]} />
    </FormPanel>
    <FormPanel open={panel === 'template'} close={() => setPanel('')} title="New template" description={templates.length ? undefined : 'Changes start from a template. Create your first one.'} submit="Save template" busy={busy} error={error} onSubmit={createTemplate}>
      <Field label="Name" name="name" required /><Choice label="Type" name="type" initial="standard" options={types} />
      <Choice label="Risk" name="risk" initial="2" options={risks} />
      <LongField label="Implementation plan" name="implementationPlan" required /><LongField label="Test plan" name="testPlan" required /><LongField label="Rollback plan" name="rollbackPlan" required />
    </FormPanel>
    {change && <FormPanel small open={panel === 'status'} close={() => setPanel('')} title="Update status" submit="Update status" busy={busy} error={error} onSubmit={async (fields) => {
      const outcome = String(fields.get('outcome') ?? '');
      if (['failed', 'rolled_back'].includes(next) && !outcome.trim()) { setError('Describe what happened before you mark this change failed or rolled back.'); return false; }
      return transition(change, next, outcome, fields.get('emergencyReviewed') === 'on');
    }}>
      <Choice label="Status" name="status" value={next} onChange={setNext} options={moves.map((value) => [value, sentenceLabel(value)] as const)} />
      {['completed', 'failed', 'rolled_back'].includes(next) && <LongField label="Outcome" name="outcome" help="Required for failed and rolled back changes." />}
      {change.type === 'emergency' && change.status === 'implementing' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="emergencyReviewed" />Review after the change is recorded</label>}
    </FormPanel>}
  </main>;
}
