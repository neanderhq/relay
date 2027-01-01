'use client';

import Link from 'next/link';
import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { AccountField, AccountPage } from '../../house/account';
import { PasswordField } from '../../house/auth';

const title = 'Join your workspace';
function InvitationAcceptanceForm() {
  const token = useSearchParams().get('token') ?? '';
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/invitations/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: data.get('name'), password: data.get('password') }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'Unable to accept the invitation. Try again.');
      location.replace('/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to accept invitation');
    } finally {
      setSubmitting(false);
    }
  }
  const options = <Link data-action="secondary" href="/login">Back to sign in</Link>;
  if (!token) return <AccountPage title={title} description="Open the full link from your invitation email, or ask for a new invitation." options={options} />;
  return <AccountPage title={title} description="Already have an account? Use its password. Otherwise choose one." submit="Join workspace"
    onSubmit={submit} busy={submitting} error={error} options={options}>
    <AccountField id="name" label="Your name" autoComplete="name" maxLength={200} />
    <PasswordField autoComplete="new-password" aria-describedby="password-help">
      <p data-auth-hint="" id="password-help">A new password needs at least 12 characters.</p>
    </PasswordField>
  </AccountPage>;
}

export default function AcceptInvitationPage() {
  return <Suspense fallback={<AccountPage title={title} description="Opening your invitation…" />}><InvitationAcceptanceForm /></Suspense>;
}
