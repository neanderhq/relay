'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

export default function SetupForm() {
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('');
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get('password') !== data.get('confirmPassword')) { setError('Passwords do not match.'); return; }
    setSubmitting(true);
    try {
      const response = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(data)) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'Unable to set up Relay. Check the connection and try again.');
      router.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to set up Relay.'); }
    finally { setSubmitting(false); }
  }
  return <main className="authPage"><section className="authCard setupCard">
    <Link className="brandMark" href="/" aria-label="Relay home">Relay</Link>
    <p className="eyebrow">First run</p><h1>Set up Relay</h1><p className="authIntro">Create your company workspace and its first administrator.</p>
    <form className="authForm" onSubmit={submit}>
      <label>Setup key<Input name="setupKey" type="password" autoComplete="off" aria-describedby="setup-key-hint" required /></label>
      <p id="setup-key-hint" className="fieldHint">Use the private setup key from the project owner. It authorizes creation of the first administrator.</p>
      <label>Company name<Input name="companyName" autoComplete="organization" maxLength={200} required /></label>
      <label>Company timezone<Input name="timezone" defaultValue="UTC" placeholder="Europe/Rome" required /></label>
      <label>Administrator name<Input name="adminName" autoComplete="name" maxLength={200} required /></label>
      <label>Email address<Input name="email" type="email" autoComplete="email" required /></label>
      <label>Password<Input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} aria-describedby="setup-password-hint" required /></label>
      <p id="setup-password-hint" className="fieldHint">Use at least 12 characters.</p>
      <label>Confirm password<Input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
      <Button type="submit" disabled={submitting}>{submitting ? 'Setting up…' : 'Create workspace'}</Button>
      {error && <p role="alert" className="authError">{error}</p>}
    </form>
    <nav className="authLinks"><Link href="/login">Already have an account? Sign in</Link></nav>
  </section></main>;
}
