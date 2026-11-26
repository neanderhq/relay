'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

function InvitationAcceptanceForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') ?? '';
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const response = await fetch('/api/auth/invitations/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name, password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Unable to accept invitation');
      router.replace('/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to accept invitation');
    } finally {
      setSubmitting(false);
    }
  }

  return <main><h1>Accept your Relay invitation</h1>{token ? <form onSubmit={submit}>
    <label>Name <input name="name" autoComplete="name" required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label>Password <input name="password" type="password" autoComplete="new-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    <button type="submit" disabled={submitting}>{submitting ? 'Accepting…' : 'Accept invitation'}</button>
    {error && <p role="alert">{error}</p>}
  </form> : <p role="alert">This invitation link is missing its token.</p>}</main>;
}

export default function AcceptInvitationPage() {
  return <Suspense fallback={<main><h1>Accept your Relay invitation</h1><p>Loading invitation…</p></main>}><InvitationAcceptanceForm /></Suspense>;
}
