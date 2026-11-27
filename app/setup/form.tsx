'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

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
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Unable to set up Relay.');
      router.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to set up Relay.'); }
    finally { setSubmitting(false); }
  }
  return <main className="authPage"><section className="authCard setupCard">
    <Link className="brandMark" href="/" aria-label="Relay home">Relay</Link>
    <p className="eyebrow">First run</p><h1>Set up Relay</h1><p className="authIntro">Create your company workspace and its first administrator.</p>
    <form className="authForm" onSubmit={submit}>
      <label>Setup key<input name="setupKey" type="password" autoComplete="off" required /></label>
      <label>Company name<input name="companyName" autoComplete="organization" maxLength={200} required /></label>
      <label>Company timezone<input name="timezone" defaultValue="UTC" placeholder="Europe/Rome" required /></label>
      <label>Administrator name<input name="adminName" autoComplete="name" maxLength={200} required /></label>
      <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
      <label>Password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
      <label>Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
      <button type="submit" disabled={submitting}>{submitting ? 'Setting up…' : 'Create workspace'}</button>
      {error && <p role="alert" className="authError">{error}</p>}
    </form>
    <nav className="authLinks"><Link href="/login">Already have an account? Sign in</Link></nav>
  </section></main>;
}
