'use client';
import { useEffect, useState } from 'react';
import { Choice, count, day, errorMessage, Field, Filter, FormPanel, ListSearch, MoreMenu, Notice, readJson, Records, Status } from '../../components/desk';
import { DateField } from '../../components/date-field';
import { Button } from '../../components/ui/button';
import { catalogDraftStorageKey, clearDraftAfterResponse, getDraftStorage, readCatalogDraft, writeCatalogDraft } from '../../lib/drafts.ts';
import { sentenceLabel } from '../../lib/labels.ts';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { RecordDrawer } from '../house/record-drawer';

type FormField = { name: string; label: string; type: string; required?: boolean; maxLength?: number };
type CatalogForm = { id: string; itemType: string; title: string; version: number; serviceOwnerId: string | null; schema: { fields?: FormField[] } };
type Request = { id: string; itemType: string; status: string; createdAt: string };
const statuses = ['pending_approval', 'approved', 'in_fulfillment', 'fulfilled', 'rejected', 'cancelled'];

export default function CatalogPage() {
  const [companyId, setCompanyId] = useState(''); const [userId, setUserId] = useState(''); const [manager, setManager] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({}); const [forms, setForms] = useState<CatalogForm[]>([]); const [requests, setRequests] = useState<Request[]>([]); const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState('laptop'); const [panel, setPanel] = useState(''); const [message, setMessage] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(''); const [status, setStatus] = useState('');
  const form = forms.find((candidate) => candidate.itemType === selected);
  const storage = () => getDraftStorage('localStorage');

  async function load() {
    try {
      const { user } = await readJson(await fetch('/api/me'));
      const query = `companyId=${encodeURIComponent(user.companyId)}`, manages = ['admin', 'it_manager'].includes(user.role);
      const [formData, requestData, ownerData] = await Promise.all([
        fetch(`/api/catalog/forms?${query}`).then(readJson), fetch(`/api/catalog?${query}`).then(readJson), manages ? fetch(`/api/catalog/approvers?${query}`).then(readJson) : null,
      ]);
      setUserId(user.id); setCompanyId(user.companyId); setManager(manages);
      setForms(formData.forms ?? []); setRequests(requestData.requests ?? []); setOwners(ownerData?.people ?? []);
    } catch (cause) { setError(errorMessage(cause, 'Unable to load the catalog.')); } finally { setLoading(false); }
  }
  useEffect(() => { const timer = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(timer); }, []);

  function choose(itemType: string) { setSelected(itemType); setDraft(readCatalogDraft(storage(), userId, itemType)); }
  function saveField(name: string, value: string) {
    const fields = { ...draft, [name]: value };
    setDraft(fields); writeCatalogDraft(storage(), userId, selected, fields);
  }
  async function submit(fields: FormData) {
    if (!form) return false;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/catalog?companyId=${encodeURIComponent(companyId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemType: selected, formData: Object.fromEntries((form.schema.fields ?? []).map(({ name }) => [name, fields.get(name) ?? ''])) }) });
      await readJson(response);
      clearDraftAfterResponse(storage(), catalogDraftStorageKey(userId, selected), response.status);
      setDraft({}); setMessage('Request sent for approval.'); await load();
      return true;
    } catch (cause) { setError(errorMessage(cause, 'Unable to submit the request.')); return false; } finally { setBusy(false); }
  }
  async function setOwner(formId: string, ownerId: string) {
    setBusy(true); setError('');
    try { await readJson(await fetch(`/api/catalog/forms?companyId=${companyId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ formId, ownerId }) })); await load(); }
    catch (cause) { setError(errorMessage(cause, 'Unable to save the service owner.')); } finally { setBusy(false); }
  }
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  const titleOf = (itemType: string) => forms.find((candidate) => candidate.itemType === itemType)?.title ?? sentenceLabel(itemType);
  const rows = requests.filter((request) => (!status || request.status === status) && titleOf(request.itemType).toLowerCase().includes(search.trim().toLowerCase()));

  return <main className="desk">
    <PageHeader title="Service catalog" metadata="Ask for equipment, software or access. Your manager and the service owner approve each request.">{companyId && <>
      {manager && <MoreMenu items={[{ label: 'Service owners', run: () => show('owners') }]} />}
      <Button disabled={!forms.length} onClick={() => { choose(form?.itemType ?? forms[0].itemType); show('new'); }}><Plus />New request</Button></>}</PageHeader>
    <Notice>{message || (!panel && error)}</Notice>
    <div data-list-tools="">
      <Filter label="Status" value={status} onChange={setStatus} options={[['', 'All statuses'], ...statuses.map((value) => [value, sentenceLabel(value)] as const)]} />
      <ListSearch label="Search requests" value={search} onChange={setSearch} />
    </div>
    <Records label="Requests" rows={rows} href={(request) => `/catalog/${request.id}`} empty={loading ? 'Loading requests…' : requests.length ? 'No requests match. Try another search or filter.' : 'No requests yet. Ask for something new.'} columns={[
      { head: count(rows.length, 'request'), cell: (request) => <span>{titleOf(request.itemType)}</span> },
      { head: 'Status', cell: (request) => <Status value={request.status} /> },
      { head: 'Requested', from: 'sm', cell: (request) => day(request.createdAt) },
    ]} />
    <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New request" submit="Submit for approval" busy={busy} error={error} kept onSubmit={submit}>
      <Choice label="Service" value={selected} onChange={choose} options={forms.map((candidate) => [candidate.itemType, candidate.title] as const)} />
      {(form?.schema.fields ?? []).map((field) => field.type === 'date'
        ? <DateField key={selected + field.name} label={field.label} name={field.name} required={field.required} value={draft[field.name] ?? ''} onChange={(value) => saveField(field.name, value)} />
        : <Field key={selected + field.name} label={field.label} name={field.name} required={field.required} maxLength={field.maxLength}
        value={draft[field.name] ?? ''} onChange={(event) => saveField(field.name, event.target.value)} />)}
    </FormPanel>
    <RecordDrawer open={panel === 'owners'} close={() => setPanel('')} title="Service owners" saving={busy}>
      <div className="grid gap-5"><p className="text-sm text-muted-foreground">The owner gives the second approval. Changes are saved right away.</p>
        {forms.map((item) => <Choice key={item.id} label={item.title} value={item.serviceOwnerId ?? ''} disabled={busy} onChange={(ownerId) => void setOwner(item.id, ownerId)} options={[['', 'Chosen automatically'], ...owners.map(({ id, name }) => [id, name] as const)]} />)}
        {error && <p role="alert" className="desk-error">{error}</p>}</div>
    </RecordDrawer>
  </main>;
}
