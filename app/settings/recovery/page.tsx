'use client';

import { useEffect, useState, type FormEvent } from 'react';

export default function RecoverySettingsPage() {
  const [companyId, setCompanyId] = useState(''); const [email, setEmail] = useState('');
  const [message, setMessage] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(true);
  useEffect(() => { let cancelled = false; void (async () => { try { const response = await fetch('/api/me'); const data = await response.json(); if (!response.ok || !data.user?.companyId) throw new Error('Sign in as a company admin to manage recovery settings.'); const id = data.user.companyId as string; const ownerResponse = await fetch(`/api/recovery/owner?companyId=${encodeURIComponent(id)}`); const owner = await ownerResponse.json(); if (!ownerResponse.ok) throw new Error(owner.error ?? 'Unable to load recovery settings'); if (!cancelled) { setCompanyId(id); setEmail(owner.ownerEmail ?? ''); } } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : 'Unable to load recovery settings'); } finally { if (!cancelled) setLoading(false); } })(); return () => { cancelled = true; }; }, []);
  async function save(event: FormEvent<HTMLFormElement>) { event.preventDefault(); setError(''); setMessage(''); const response = await fetch(`/api/recovery/owner?companyId=${encodeURIComponent(companyId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerEmail: email }) }); const data = await response.json(); if (!response.ok) { setError(data.error ?? 'Unable to save owner email'); return; } setMessage('Recovery owner email saved.'); }
  return <main><h1>Administrator recovery</h1><p>This address receives break-glass administrator reset links.</p>{loading ? <p>Loading…</p> : companyId && <form onSubmit={save}><label>Recovery owner email <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label><button type="submit">Save recovery email</button></form>}{error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}</main>;
}
