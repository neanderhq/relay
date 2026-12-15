'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import { useSessionResume } from '../components/workspace-session';

export function WorkspaceStartHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!sessionStorage.getItem('relay-focus-new-workspace')) return;
    sessionStorage.removeItem('relay-focus-new-workspace');
    heading.current?.focus();
  }, []);
  return <h2 ref={heading} tabIndex={-1}>Bring your team into Relay</h2>;
}

export default function SignOutButton() {
  const router = useRouter();
  const refreshSession = useCallback(() => router.refresh(), [router]);
  useSessionResume(refreshSession);

  async function signOut() {
    await fetch('/api/auth/sign-out', { method: 'POST' });
    router.refresh();
  }
  return <button className="authAction" type="button" onClick={signOut}>Sign out</button>;
}
