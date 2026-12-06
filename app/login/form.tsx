'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

export default function LoginForm({ setupOpen }: { setupOpen: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: data.get('password') }) });
      if (response.status === 401) throw new Error('That email and password combination was not recognized. Try again.');
      if (response.status === 429) throw new Error('Too many sign-in attempts. Wait a few minutes, then try again.');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Unable to sign in. Try again.');
      router.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in. Try again.'); }
    finally { setSubmitting(false); }
  }
  return <main className="authPage"><section className="authCard">
    <Link className="brandMark" href="/" aria-label="Relay home">Relay</Link>
    <p className="eyebrow">Your service desk</p><h1>Welcome back</h1><p className="authIntro">Sign in to your Relay workspace.</p>
    <form className="authForm" onSubmit={submit}>
      <label>Email address<Input name="email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>Password<Input name="password" type="password" autoComplete="current-password" required /></label>
      <Button type="submit" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in'}</Button>
      {error && <p role="alert" className="authError">{error}</p>}
    </form>
    <nav className="authLinks"><Link href="/forgot-password">Forgot your password?</Link>{setupOpen && <Link href="/setup">First time here? Set up Relay</Link>}</nav>
  </section></main>;
}
