'use client';

import Link from 'next/link';
import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { AccountPage } from '../house/account';
import { PasswordField } from '../house/auth';

const title = 'Choose a new password';
function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const [error, setError] = useState(''); const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/recovery/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password: data.get('password') }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'Unable to reset password');
      location.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to reset password'); }
    finally { setSubmitting(false); }
  }
  const options = <><Link data-action="secondary" href="/forgot-password">Request a new link</Link><Link data-action="secondary" href="/login">Back to sign in</Link></>;
  if (!token) return <AccountPage title={title} description="Open the full link from your email, or request a new one." options={options} />;
  return <AccountPage title={title} description="You’ll be signed in right after." submit="Save password" onSubmit={submit} busy={submitting} error={error} options={options}>
    <PasswordField autoComplete="new-password" minLength={12} maxLength={200} aria-describedby="password-help">
      <p data-auth-hint="" id="password-help">Use at least 12 characters.</p>
    </PasswordField>
  </AccountPage>;
}
export default function ResetPage() { return <Suspense fallback={<AccountPage title={title} description="Opening your link…" />}><ResetForm /></Suspense>; }
