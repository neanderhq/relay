'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Role = 'admin' | 'it_manager' | 'technician' | 'requester' | 'approver';
type Article = { id: string; title: string; body: string; visibility: 'employee' | 'it_only'; status: 'draft' | 'review' | 'published' | 'archived'; ownerId: string; reviewerId: string | null; version: number };
type Person = { id: string; name: string; role: Role };
type Me = { user: { id: string; companyId: string; role: Role } };
const staff: Role[] = ['admin', 'it_manager', 'technician'];

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `Request failed (${response.status})`), { status: response.status });
  return data;
}

export default function Knowledge() {
  const [me, setMe] = useState<Me['user'] | null>(null);
  const [articles, setArticles] = useState<Article[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'draft' | 'review' | 'published'>('draft');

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
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load knowledge articles.');
    }
  }, [status]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(url: string, method: string, body: Record<string, unknown>, success: string) {
    setBusy(true); setMessage('');
    try {
      await readJson(await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      setMessage(success); await load();
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      setMessage(status === 409 ? `Conflict: ${error instanceof Error ? error.message : 'This article changed. Reload and try again.'}` : error instanceof Error ? error.message : 'Unable to save the article.');
    } finally { setBusy(false); }
  }

  async function createArticle(form: FormData) {
    if (!me) return;
    await submit(`/api/knowledge?companyId=${encodeURIComponent(me.companyId)}`, 'POST', { title: form.get('title'), body: form.get('body'), visibility: form.get('visibility') }, 'Draft article created.');
  }

  const isStaff = !!me && staff.includes(me.role);

  return <main className="ticketWorkspace"><Link href="/">← Neander IT Service Desk workspace</Link>
    <h1>Knowledge</h1>
    <p>Browse articles and move drafts through review before publication.</p>
    {message && <p role="status" aria-live="polite">{message}</p>}

    {isStaff && <section className="ticketPanel" aria-labelledby="create-article-heading">
      <h2 id="create-article-heading">Create a draft</h2>
      <form action={createArticle}>
        <label>Title <input name="title" required maxLength={200} /></label>
        <label>Article <textarea name="body" required /></label>
        <label>Visibility <select name="visibility" defaultValue="employee"><option value="employee">Employees</option><option value="it_only">IT only</option></select></label>
        <button data-action="primary" disabled={busy}>Save draft</button>
      </form>
    </section>}

    <section className="ticketPanel" aria-labelledby="article-list-heading">
      <h2 id="article-list-heading">Articles</h2>
      {isStaff && <nav aria-label="Article status">{(['draft','review','published'] as const).map((value) => <button key={value} aria-pressed={status === value} onClick={() => setStatus(value)}>{value === 'review' ? 'In review' : value}</button>)}</nav>}
      {articles.length === 0 ? <p>No articles found.</p> : <ul>{articles.map((article) => {
        const isOwner = article.ownerId === me?.id;
        const isReviewer = article.reviewerId === me?.id && !isOwner;
        const reviewers = people.filter((person) => staff.includes(person.role) && person.id !== article.ownerId);
        return <li key={article.id}>
          <h3>{article.title}</h3>
          <p>{article.visibility === 'it_only' ? 'IT only' : 'Employees'} · {article.status} · version {article.version}</p>
          {isStaff && <p>Owner: {people.find((person) => person.id === article.ownerId)?.name ?? 'Unknown user'} · Reviewer: {article.reviewerId ? people.find((person) => person.id === article.reviewerId)?.name ?? 'Unknown user' : 'Unassigned'}</p>}
          <p>{article.body}</p>
          {isStaff && isOwner && article.status === 'draft' && <>
            <details>
              <summary>Edit draft</summary>
              <form onSubmit={(event) => {
                event.preventDefault(); const form = new FormData(event.currentTarget);
                void submit(`/api/knowledge/${article.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { version: article.version, title: form.get('title'), body: form.get('body'), visibility: form.get('visibility') }, 'Draft saved.');
              }}>
                <label>Title <input name="title" defaultValue={article.title} required maxLength={200} /></label>
                <label>Article <textarea name="body" defaultValue={article.body} required /></label>
                <label>Visibility <select name="visibility" defaultValue={article.visibility}><option value="employee">Employees</option><option value="it_only">IT only</option></select></label>
                <button data-action="primary" disabled={busy}>Save draft</button>
              </form>
            </details>
            <form onSubmit={(event) => {
              event.preventDefault(); const form = new FormData(event.currentTarget);
              void submit(`/api/knowledge/${article.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { action: 'review', reviewerId: form.get('reviewerId'), version: article.version }, 'Review requested.');
            }}>
              <label>Reviewer <select name="reviewerId" required defaultValue=""><option value="" disabled>Select a reviewer</option>{reviewers.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
              <button disabled={busy || reviewers.length === 0}>Request review</button>
            </form>
          </>}
          {isStaff && article.status === 'review' && <>{isReviewer ? <button disabled={busy} onClick={() => void submit(`/api/knowledge/${article.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { action: 'publish', version: article.version }, 'Article published.')}>Publish article</button> : isOwner && <p>Publishing is blocked because the reviewer must differ from the article owner. Ask the assigned independent reviewer to publish.</p>}</>}
          {isStaff && (article.status === 'draft' || article.status === 'published') && <button disabled={busy} onClick={() => void submit(`/api/knowledge/${article.id}?companyId=${encodeURIComponent(me!.companyId)}`, 'PATCH', { action: 'archive' }, 'Article archived.')}>Archive article</button>}
        </li>;
      })}</ul>}
    </section>
  </main>;
}
