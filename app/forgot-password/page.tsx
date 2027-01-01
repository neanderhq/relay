'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AccountPage, EmailField } from '../house/account';

export default function ForgotPasswordPage() {
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setNotice(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/recovery/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: data.get('email') }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'Unable to request a password reset');
      setNotice('If this address has an account, a reset link is on its way.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to request a password reset'); }
    finally { setSubmitting(false); }
  }
  return <AccountPage title="Reset your password" description="Enter your account email to get a reset link." submit="Send reset link"
    onSubmit={submit} busy={submitting} error={error} notice={notice}
    options={<Link data-action="secondary" href="/login">Back to sign in</Link>}><EmailField /></AccountPage>;
}
