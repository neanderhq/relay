'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { SignInPage } from "../house/auth";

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
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in. Try again.'); }
    finally { setSubmitting(false); }
  }
  return <SignInPage onSubmit={submit} busy={submitting} email={email} onEmail={setEmail}
    error={error} action="/api/auth/sign-in" recover="/forgot-password" maxLength={256}
    options={setupOpen && <Link data-action="secondary" href="/setup">Set up Neander IT Service Desk</Link>} />;
}
