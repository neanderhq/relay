'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import AuthFrame from '../../components/auth-frame';

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/recovery/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: data.get('email') }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'Unable to request a password reset');
      setSent(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to request a password reset'); }
    finally { setSubmitting(false); }
  }
  return <AuthFrame><h1>Forgot your password?</h1><p className="authIntro">Enter your account email and we will send a reset link.</p>{sent ? <p role="status" className="authIntro">If that address belongs to an active Neander IT Service Desk account, a reset link will be sent.</p> : <form className="authForm" onSubmit={submit}>
    <label>Email <input name="email" type="email" autoComplete="email" required /></label>
    <button type="submit" disabled={submitting}>{submitting ? 'Sending…' : 'Send reset link'}</button>
    {error && <p role="alert" className="authError">{error}</p>}
  </form>}<nav className="authLinks" aria-label="Other options"><Link className="authGhost" href="/login">Back to sign in</Link></nav></AuthFrame>;
}
