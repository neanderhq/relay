'use client';
import { useEffect, useState } from 'react';
import { Choice, count, errorMessage, Facts, Field, Filter, FormPanel, ListSearch, LongField, moment, MoreMenu, Notice, Person, readJson, Records, Status, type Option } from '../../components/desk';
import { DateField, formatDay } from '../../components/date-field';
import { Button } from '../../components/ui/button';
import { sentenceLabel } from '../../lib/labels.ts';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { RecordDrawer } from '../house/record-drawer';
type Asset = { id: string; version: number; assetTag: string; name: string; type: string; status: string; serialNumber?: string | null; custodianId: string | null; siteId?: string | null; serviceId?: string | null; warrantyExpires?: string | null; renewalDate?: string | null };
type NamedOption = { id: string; name: string };
type History = { id: string; action: string; createdAt: string };
type Preview = { rows?: { row: number; values: Record<string, string>; errors: string[] }[] };
const types: Option[] = [['equipment', 'Equipment'], ['license', 'License']];
const statuses: Option[] = ['in_stock', 'assigned', 'in_repair', 'retired'].map((value) => [value, sentenceLabel(value)]);
const named = (rows: NamedOption[], empty: string): Option[] => [['', empty], ...rows.map(({ id, name }) => [id, name] as const)];

export default function AssetsPage() {
  const [companyId, setCompanyId] = useState(''); const [staff, setStaff] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]); const [services, setServices] = useState<NamedOption[]>([]); const [sites, setSites] = useState<NamedOption[]>([]); const [people, setPeople] = useState<NamedOption[]>([]);
  const [selected, setSelected] = useState<Asset | null>(null); const [opened, setOpened] = useState(false); const [history, setHistory] = useState<History[]>([]);
  const [message, setMessage] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [panel, setPanel] = useState('');
  const [search, setSearch] = useState(''); const [type, setType] = useState(''); const [status, setStatus] = useState('');
  const [csv, setCsv] = useState(''); const [preview, setPreview] = useState<Preview | null>(null); const [importKey, setImportKey] = useState(() => crypto.randomUUID());

  async function load() {
    try {
      const { user } = await readJson(await fetch('/api/me'));
      const id = user.companyId;
      const [resources, members] = await Promise.all([fetch(`/api/assets?companyId=${id}`).then(readJson), fetch(`/api/people/directory?companyId=${id}`).then(readJson)]);
      setCompanyId(id); setStaff(['admin', 'it_manager', 'technician'].includes(user.role));
      setAssets(resources.assets ?? []); setServices(resources.services ?? []); setSites(resources.sites ?? []); setPeople(members.people ?? []);
    } catch (cause) { setError(errorMessage(cause, 'Unable to load assets.')); }
  }
  useEffect(() => { const timer = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(timer); }, []);

  async function showAsset(asset: Asset) {
    setSelected(asset); setHistory([]); setOpened(true);
    try { setHistory((await readJson(await fetch(`/api/assets/${asset.id}?companyId=${companyId}`))).history ?? []); } catch (cause) { setError(errorMessage(cause, 'Unable to load the history.')); }
  }
  async function send(path: string, method: string, body: unknown) {
    setBusy(true); setError(''); setMessage('');
    try { return await readJson(await fetch(`/api/assets${path}?companyId=${companyId}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })); }
    catch (cause) { setError(errorMessage(cause, 'Unable to save.')); return null; } finally { setBusy(false); }
  }
  async function importCsv(apply: boolean) {
    const data = await send('', 'POST', { kind: 'import', csv, idempotencyKey: importKey, apply });
    if (!data) return false;
    setPreview(data);
    if (!apply) return false;
    setCsv(''); setPreview(null); setImportKey(crypto.randomUUID()); setMessage('Assets imported.'); await load();
    return true;
  }
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  const nameOf = (id: string | null) => people.find((person) => person.id === id)?.name ?? 'Unknown user';
  const rows = assets.filter((asset) => (!type || asset.type === type) && (!status || asset.status === status)
    && `${asset.assetTag} ${asset.name} ${asset.serialNumber ?? ''} ${asset.custodianId ? nameOf(asset.custodianId) : ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const ready = !!preview?.rows?.length && preview.rows.every((row) => !row.errors.length);

  return <main className="desk">
    <PageHeader title="Assets" metadata="Equipment and licenses, and who has them.">{staff && <>
      <MoreMenu items={[{ label: 'Import CSV', run: () => show('import') }, { label: 'Export CSV', href: `/api/assets?companyId=${companyId}&export=csv` }]} />
      <Button onClick={() => show('new')}><Plus />New asset</Button></>}</PageHeader>
    {!opened && <Notice>{message || (!panel && error)}</Notice>}
    <div data-list-tools="">
      <Filter label="Type" value={type} onChange={setType} options={[['', 'All types'], ...types]} />
      <Filter label="Status" value={status} onChange={setStatus} options={[['', 'All statuses'], ...statuses]} />
      <ListSearch label="Search assets" value={search} onChange={setSearch} />
    </div>
    <Records label="Assets" rows={rows} open={(asset) => { setMessage(''); setError(''); void showAsset(asset); }}
      empty={assets.length ? 'No assets match. Try another search or filter.' : staff ? 'No assets yet. Add one or import a CSV file.' : 'No assets assigned to you.'} columns={[
        { head: count(rows.length, 'asset'), cell: (asset) => <><span>{asset.name}</span><small>{asset.assetTag}</small></> },
        { head: 'Status', cell: (asset) => <Status value={asset.status} /> },
        { head: 'Type', from: 'sm', cell: (asset) => sentenceLabel(asset.type) },
        { head: 'Assigned to', from: 'lg', cell: (asset) => <Person id={asset.custodianId} name={nameOf(asset.custodianId)} /> },
      ]} />

    <RecordDrawer open={opened} close={() => setOpened(false)} title={selected?.name ?? 'Asset'} footer={staff && <Button onClick={() => show('edit')}>Edit details</Button>}>
      {selected && <div className="grid gap-5">
        <Notice>{message || (!panel && error)}</Notice>
        <div className="desk-part"><Facts items={[['Asset tag', selected.assetTag], ['Type', sentenceLabel(selected.type)], ['Status', <Status key="status" value={selected.status} />], ['Serial number', selected.serialNumber || '—'],
          ['Assigned to', <Person key="person" id={selected.custodianId} name={nameOf(selected.custodianId)} />], ['Service', services.find(({ id }) => id === selected.serviceId)?.name ?? '—'],
          ['Site', sites.find(({ id }) => id === selected.siteId)?.name ?? '—'], ['Warranty ends', selected.warrantyExpires ? formatDay(selected.warrantyExpires.slice(0, 10)) : '—'], ['Renewal date', selected.renewalDate ? formatDay(selected.renewalDate.slice(0, 10)) : '—']]} /></div>
        {history.length > 0 && <section className="desk-part"><h3>History</h3><ol className="desk-list">{history.map((item) => <li key={item.id}><span>{sentenceLabel(item.action)}</span><time dateTime={item.createdAt}>{moment(item.createdAt)}</time></li>)}</ol></section>}
      </div>}
    </RecordDrawer>
    <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New asset" submit="Create asset" busy={busy} error={error} onSubmit={async (fields) => {
      if (!await send('', 'POST', Object.fromEntries(fields))) return false;
      setMessage('Asset created.'); await load(); return true;
    }}>
      <Field label="Name" name="name" required /><Field label="Asset tag" name="assetTag" required />
      <Choice label="Type" name="type" initial="equipment" options={types} /><Choice label="Status" name="status" initial="in_stock" options={statuses} />
      <Field label="Serial number" name="serialNumber" /><Choice label="Assigned to" name="custodianId" options={named(people, 'Nobody')} />
    </FormPanel>
    {selected && <FormPanel open={panel === 'edit'} close={() => setPanel('')} title="Edit details" submit="Save" busy={busy} error={error} onSubmit={async (fields) => {
      const data = await send('/' + selected.id, 'PATCH', { version: selected.version, ...Object.fromEntries(['serviceId', 'siteId', 'warrantyExpires', 'renewalDate'].map((key) => [key, fields.get(key) || null])) });
      if (!data) return false;
      setMessage('Asset saved.'); await Promise.all([load(), showAsset(data.asset)]); return true;
    }}>
      <Choice label="Service" name="serviceId" initial={selected.serviceId ?? ''} options={named(services, 'No service')} /><Choice label="Site" name="siteId" initial={selected.siteId ?? ''} options={named(sites, 'No site')} />
      <DateField label="Warranty ends" name="warrantyExpires" initial={selected.warrantyExpires ?? ''} /><DateField label="Renewal date" name="renewalDate" initial={selected.renewalDate ?? ''} />
    </FormPanel>}
    <FormPanel open={panel === 'import'} close={() => setPanel('')} title="Import assets" submit={ready ? `Import ${count(preview.rows!.length, 'asset')}` : 'Check file'} busy={busy} error={error} onSubmit={() => importCsv(ready)}>
      <LongField label="CSV contents" required rows={8} value={csv} onChange={(event) => { setCsv(event.target.value); setPreview(null); setImportKey(crypto.randomUUID()); }} help="Start with a heading row: assetTag,type,name" />
      {preview?.rows && <section className="desk-part" aria-label="Import check"><h3>{ready ? 'Ready to import' : 'Fix these rows'}</h3><ul className="desk-list">{preview.rows.map((row) => <li key={row.row}><span>{row.values.name || row.values.assetTag || `Row ${row.row}`}</span><small>{row.errors.join('; ') || 'Ready'}</small></li>)}</ul></section>}
    </FormPanel>
  </main>;
}
