'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { SignInPage } from "../house/auth";
import { accountFooter } from "../house/shell";

export default function LoginForm({ setupOpen }: { setupOpen: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter(), pathname = usePathname();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSubmitting(true);
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: data.get('password') }) });
      if (response.status === 401) throw new Error('The email or password is wrong. Check both and try again.');
      if (response.status === 429) throw new Error('Too many tries. Wait a few minutes and try again.');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Unable to sign in. Try again.');
      // At any other address the page that was asked for opens right here.
      if (pathname === '/login') router.replace('/');
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in. Try again.'); }
    finally { setSubmitting(false); }
  }
  return <SignInPage onSubmit={submit} busy={submitting} email={email} onEmail={setEmail}
    error={error} action="/api/auth/sign-in" recover="/forgot-password" maxLength={256}
    footer={setupOpen ? accountFooter : 'No account yet? Ask your IT administrator to invite you.'}
    options={setupOpen && <Link data-action="secondary" href="/setup">Create an account</Link>} />;
}
