'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AccountField, AccountPage, EmailField, rememberEmail } from '../house/account';
import { PasswordField } from '../house/auth';

export default function SetupForm() {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    const url = new URL(location.href);
    const linkCode = url.searchParams.get('oobCode');
    if (!linkCode) return;
    history.replaceState(null, '', url.pathname);
    queueMicrotask(() => setCode(linkCode));
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setNotice('');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setSubmitting(true);
    try {
      const body = code ? { ...data, code } : { action: 'send-link', email: data.email };
      const response = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'Unable to create the workspace. Check the connection and try again.');
      if (code) {
        rememberEmail();
        sessionStorage.setItem('relay-focus-new-workspace', '1');
        location.replace('/');
      } else {
        rememberEmail(String(data.email));
        setNotice('If this is the publisher’s address, a verification link is on its way.');
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to create the workspace.'); }
    finally { setSubmitting(false); }
  }
  return <AccountPage title="Create your workspace" action="/api/setup" onSubmit={submit} busy={submitting} error={error} notice={notice}
    description={code ? 'You’ll be its first administrator.' : 'Use the email address you published with in Neander. Your team joins by invitation.'}
    submit={code ? 'Create workspace' : 'Send verification email'}
    options={<>
      {code && <button type="button" data-action="secondary" onClick={() => { setCode(''); setError(''); }}>Request a new link</button>}
      <Link data-action="secondary" href="/login">Back to sign in</Link>
    </>}>
    <EmailField key={code ? 'claim' : 'request'} remembered />
    {code && <>
      <AccountField id="adminName" label="Your name" autoComplete="name" maxLength={200} />
      <AccountField id="companyName" label="Company name" autoComplete="organization" maxLength={200} />
      <TimeZone />
      <PasswordField autoComplete="new-password" minLength={12} maxLength={200} aria-describedby="password-help">
        <p data-auth-hint="" id="password-help">Use at least 12 characters.</p>
      </PasswordField>
    </>}
  </AccountPage>;
}

// Response times count in this zone. This computer's own is nearly always the right one.
function TimeZone() {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone, zones = Intl.supportedValuesOf('timeZone');
  return <div data-auth-field="">
    <label htmlFor="timezone">Time zone</label>
    <select id="timezone" name="timezone" defaultValue={own} className="h-11 w-full rounded-[10px] border border-(--auth-border) bg-(--auth-control) px-3 text-base sm:text-sm">
      {(zones.includes(own) ? zones : [own, ...zones]).map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
    </select>
  </div>;
}
