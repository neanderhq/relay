'use client';

import { useRouter } from 'next/navigation';

export default function SignOutButton() {
  const router = useRouter();
  async function signOut() {
    await fetch('/api/auth/sign-out', { method: 'POST' });
    router.refresh();
  }
  return <button className="authAction" type="button" onClick={signOut}>Sign out</button>;
}
