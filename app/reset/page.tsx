'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import AuthFrame from '../../components/auth-frame';

function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const router = useRouter();
  const [error, setError] = useState(''); const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/recovery/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password: data.get('password') }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'Unable to reset password');
      router.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to reset password'); }
    finally { setSubmitting(false); }
  }
  return <AuthFrame><h1>Reset your password</h1>{token ? <form className="authForm" onSubmit={submit}>
    <label>New password <input name="password" type="password" autoComplete="new-password" minLength={12} required /></label>
    <button type="submit" disabled={submitting}>{submitting ? 'Saving…' : 'Reset password'}</button>
    {error && <p role="alert" className="authError">{error}</p>}
  </form> : <p role="alert" className="authError">This reset link is missing its token.</p>}</AuthFrame>;
}
export default function ResetPage() { return <Suspense fallback={<AuthFrame><h1>Reset your password</h1><p className="authIntro">Loading reset link…</p></AuthFrame>}><ResetForm /></Suspense>; }
