'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import AuthFrame from '../../../components/auth-frame';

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
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'Unable to accept the invitation. Try again.');
      router.replace('/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to accept invitation');
    } finally {
      setSubmitting(false);
    }
  }

  return <AuthFrame>
    <h1>Accept your Neander IT Service Desk invitation</h1>
    {token ? <>
      <p className="authIntro">Join your company’s service desk using the account from your invitation.</p>
      <form className="authForm" onSubmit={submit}>
        <label>Name<Input name="name" autoComplete="name" required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Password<Input name="password" type="password" autoComplete="new-password" required value={password} aria-describedby="invite-password-hint" onChange={(event) => setPassword(event.target.value)} /></label>
        <p id="invite-password-hint" className="fieldHint">Use your current Neander IT Service Desk password if you have an account. Otherwise choose at least 12 characters.</p>
        <Button type="submit" disabled={submitting}>{submitting ? 'Accepting…' : 'Accept invitation'}</Button>
        {error && <p role="alert" className="authError">{error}</p>}
      </form>
    </> : <p role="alert" className="authError">Open the full link from your invitation email. Ask the sender for a new invitation if the link is missing.</p>}
    <nav className="authLinks" aria-label="Other options"><Link className="authGhost" href="/login">Back to sign in</Link></nav>
  </AuthFrame>;
}

export default function AcceptInvitationPage() {
  return <Suspense fallback={<main><h1>Accept your Neander IT Service Desk invitation</h1><p>Loading invitation…</p></main>}><InvitationAcceptanceForm /></Suspense>;
}
