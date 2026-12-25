'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import AuthFrame from '../../components/auth-frame';

export default function SetupForm() {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const rejection = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const url = new URL(location.href);
    const linkCode = url.searchParams.get('oobCode');
    if (linkCode) {
      history.replaceState(null, '', url.pathname);
      queueMicrotask(() => setCode(linkCode));
    }
    heading.current?.focus();
  }, []);
  useEffect(() => { if (error) rejection.current?.focus(); }, [error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setNotice('');
    const form = event.currentTarget;
    const data = new FormData(form);
    if (code && data.get('password') !== data.get('confirmPassword')) { setError('Passwords do not match.'); return; }
    setSubmitting(true);
    try {
      const body = code ? { ...Object.fromEntries(data), code } : { action: 'send-link', email: data.get('email') };
      const response = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'Unable to set up Neander IT Service Desk. Check the connection and try again.');
      if (code) {
        sessionStorage.setItem('relay-focus-new-workspace', '1');
        router.replace('/');
      } else setNotice('If this is the publisher’s address, check your email for a sign-in link.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to set up Neander IT Service Desk.'); }
    finally { setSubmitting(false); }
  }
  return <AuthFrame wide>
    <h1 ref={heading} tabIndex={-1}>Set up Neander IT Service Desk</h1><p className="authIntro">{code ? 'Enter the email that received the link and create your admin password.' : 'Use the email address you published with in Neander.'}</p>
    <form className="authForm" method="post" action="/api/setup" onSubmit={submit}>
      {code && <>
        <label>Company name<Input name="companyName" autoComplete="organization" maxLength={200} required /></label>
        <label>Company timezone<Input name="timezone" defaultValue="UTC" placeholder="Europe/Rome" required /></label>
        <label>Administrator name<Input name="adminName" autoComplete="name" maxLength={200} required /></label>
      </>}
      <label>Email address<Input name="email" type="email" autoComplete="email" required /></label>
      {code && <>
        <label>Password<Input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} aria-describedby="setup-password-hint" required /></label>
        <p id="setup-password-hint" className="fieldHint">Use at least 12 characters.</p>
        <label>Confirm password<Input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
      </>}
      <Button type="submit" disabled={submitting}>{submitting ? 'Working…' : code ? 'Create workspace' : 'Send sign-in link'}</Button>
      {error && <p role="alert" className="authError" ref={rejection} tabIndex={-1}>{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
    <nav className="authLinks" aria-label="Other options">{code && <Button type="button" variant="secondary" className="authSecondary" onClick={()=>{setCode('');setError('');heading.current?.focus();}}>Request a new sign-in link</Button>}<Link className={code ? 'authGhost' : 'authSecondary'} href="/login">Already have an account? Sign in</Link></nav>
  </AuthFrame>;
}
