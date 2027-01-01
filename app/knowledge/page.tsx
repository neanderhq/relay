'use client';

import { useCallback, useEffect, useState } from 'react';
import { Choice, count, errorMessage, Facts, Field, FormPanel, ListSearch, LongField, Notice, Person as Owner, readJson, Records, Status, type Option } from '../../components/desk';
import { Button } from '../../components/ui/button';
import { Plus } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { RecordDrawer } from '../house/record-drawer';
import { Segments } from '../house/segments';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type Article = { id: string; title: string; body: string; visibility: 'employee' | 'it_only'; status: 'draft' | 'review' | 'published' | 'archived'; ownerId: string; reviewerId: string | null; version: number };
type Person = { id: string; name: string; role: Role };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];

const audiences: Option[] = [['employee', 'Employees'], ['it_only', 'IT only']];
const tabs = [{ value: 'published', label: 'Published' }, { value: 'review', label: 'In review' }, { value: 'draft', label: 'Drafts' }];

export default function Knowledge() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [articles, setArticles] = useState<Article[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'draft' | 'review' | 'published'>('published');
  const [selectedId, setSelectedId] = useState(''); const [opened, setOpened] = useState(false); const [panel, setPanel] = useState(''); const [error, setError] = useState(''); const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    try {
      const { user } = await readJson(await fetch('/api/me')) as Me;
      setMe(user);
      const [articleData, peopleData] = await Promise.all([
        readJson(await fetch(`/api/knowledge?companyId=${encodeURIComponent(user.companyId)}${staff.includes(user.role) ? `&status=${status}` : ''}`)),
        readJson(await fetch(`/api/people/directory?companyId=${encodeURIComponent(user.companyId)}`)),
      ]);
      setArticles(articleData.articles ?? []);
      setPeople((peopleData.people ?? []) as Person[]);
      // A link from another page names the article to open.
      const linked = new URLSearchParams(window.location.search).get('article');
      if (linked) {
        window.history.replaceState(null, '', window.location.pathname);
        setSelectedId(linked);
        setOpened((articleData.articles ?? []).some((article: Article) => article.id === linked));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load knowledge articles.');
    }
  }, [status]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(url: string, method: string, body: Record<string, unknown>, success: string) {
    setBusy(true); setMessage(''); setError('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success); await load(); return true;
    } catch (cause) {
      setError(errorMessage(cause, 'Unable to save the article.')); return false;
    } finally { setBusy(false); }
  }

  async function createArticle(form: FormData) {
    if (!me) return false;
    const saved = await submit(`/api/knowledge?companyId=${encodeURIComponent(me.companyId)}`, 'POST', { title: form.get('title'), body: form.get('body'), visibility: form.get('visibility') }, 'Draft saved.');
    if (saved) setStatus('draft');
    return saved;
  }

  const isStaff = !!me && staff.includes(me.role);

  const nameOf = (id: string | null) => people.find((person) => person.id === id)?.name ?? 'Unknown user';
  const article = articles.find((row) => row.id === selectedId);
  const rows = articles.filter((row) => `${row.title} ${row.body}`.toLowerCase().includes(search.trim().toLowerCase()));
  const isOwner = !!article && article.ownerId === me?.id;
  const reviewers = people.filter((person) => staff.includes(person.role) && person.id !== article?.ownerId).map((person) => [person.id, person.name] as const);
  function show(next: string) { setError(''); setMessage(''); setPanel(next); }
  async function change(body: Record<string, unknown>, success: string, leaves = false) {
    const saved = await submit(`/api/knowledge/${article!.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', body, success);
    if (saved && leaves) setOpened(false);
    return saved;
  }

  return <main className="desk">
    <PageHeader title="Knowledge" metadata="Answers your team can find without a ticket.">{isStaff ? <Button onClick={() => show('new')}><Plus />New article</Button> : me && <ListSearch label="Search articles" value={search} onChange={setSearch} />}</PageHeader>
    {!opened && <Notice>{message || (!panel && error)}</Notice>}
    {isStaff && <div data-list-tools=""><div data-tab-scroll=""><Segments label="Article status" value={status} options={tabs} onSelect={(value) => setStatus(value as typeof status)} /></div>
      <ListSearch label="Search articles" value={search} onChange={setSearch} /></div>}
    <Records label="Articles" rows={rows} open={(row) => { setMessage(''); setError(''); setSelectedId(row.id); setOpened(true); }}
      empty={search ? 'No articles match. Try another search.' : status === 'published' ? 'No published articles yet.' : status === 'review' ? 'Nothing is waiting for review.' : 'No drafts.'} columns={[
        { head: count(rows.length, 'article'), cell: (row) => <><span>{row.title}</span><small>{row.body}</small></> },
        ...(isStaff ? [
          { head: 'Visible to', from: 'sm' as const, cell: (row: Article) => row.visibility === 'it_only' ? 'IT only' : 'Employees' },
          { head: 'Owner', from: 'lg' as const, cell: (row: Article) => <Owner id={row.ownerId} name={nameOf(row.ownerId)} /> },
        ] : []),
      ]} />

    <RecordDrawer wide open={opened} close={() => setOpened(false)} title={article?.title ?? 'Article'} saving={busy} footer={isStaff && article && <>
      {['draft', 'published'].includes(article.status) && <Button variant="outline" disabled={busy} onClick={() => void change({ action: 'archive' }, 'Article archived.', true)}>Archive</Button>}
      {isOwner && article.status === 'draft' && <><Button variant="outline" disabled={busy} onClick={() => show('edit')}>Edit</Button><Button disabled={busy || !reviewers.length} onClick={() => show('review')}>Request review</Button></>}
      {article.status === 'review' && article.reviewerId === me?.id && !isOwner && <Button disabled={busy} onClick={() => void change({ action: 'publish', version: article.version }, 'Article published.', true)}>Publish</Button>}</>}>
      {article && <div className="grid gap-5">
        <Notice>{message || (!panel && error)}</Notice>
        {isStaff && <div className="desk-part"><Facts items={[['Status', <Status key="status" value={article.status} />], ['Visible to', article.visibility === 'it_only' ? 'IT only' : 'Employees'],
          ['Owner', <Owner key="owner" id={article.ownerId} name={nameOf(article.ownerId)} />], ['Reviewer', <Owner key="reviewer" id={article.reviewerId} name={nameOf(article.reviewerId)} />]]} />
          {isOwner && article.status === 'review' && <p className="text-muted-foreground">{nameOf(article.reviewerId)} publishes this article after reading it.</p>}</div>}
        <div className="desk-part"><p className="desk-article">{article.body}</p></div>
      </div>}
    </RecordDrawer>
    <FormPanel open={panel === 'new'} close={() => setPanel('')} title="New article" submit="Save draft" busy={busy} error={error} onSubmit={createArticle}>
      <Field label="Title" name="title" required maxLength={200} /><LongField label="Article" name="body" required rows={12} /><Choice label="Visible to" name="visibility" initial="employee" options={audiences} />
    </FormPanel>
    {article && <FormPanel open={panel === 'edit'} close={() => setPanel('')} title="Edit draft" submit="Save draft" busy={busy} error={error}
      onSubmit={(fields) => change({ version: article.version, title: fields.get('title'), body: fields.get('body'), visibility: fields.get('visibility') }, 'Draft saved.')}>
      <Field label="Title" name="title" required maxLength={200} defaultValue={article.title} /><LongField label="Article" name="body" required rows={12} defaultValue={article.body} /><Choice label="Visible to" name="visibility" initial={article.visibility} options={audiences} />
    </FormPanel>}
    {article && <FormPanel small open={panel === 'review'} close={() => setPanel('')} title="Request review" description="Someone other than you checks and publishes the article." submit="Request review" busy={busy} error={error}
      onSubmit={(fields) => change({ action: 'review', reviewerId: fields.get('reviewerId'), version: article.version }, 'Review requested.', true)}>
      <Choice label="Reviewer" name="reviewerId" required placeholder="Select a reviewer" options={reviewers} />
    </FormPanel>}
  </main>;
}
