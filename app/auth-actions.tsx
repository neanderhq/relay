'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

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
  async function signOut() {
    await fetch('/api/auth/sign-out', { method: 'POST' });
    router.refresh();
  }
  return <button className="authAction" type="button" onClick={signOut}>Sign out</button>;
}
