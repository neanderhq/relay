'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const SignedInWorkspaceContext = createContext(false);
type WorkspaceAccess = 'active' | 'accessLost' | 'signedOut';

export function useSessionResume(check: (() => void) | null) {
  useEffect(() => {
    if (!check) return;
    const recheck = check;
    let frame = 0;
    function onResume() {
      if (document.visibilityState !== 'visible') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(recheck);
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) onResume();
    }
    window.addEventListener('focus', onResume);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [check]);
}

export function useWorkspaceRequest() {
  const router = useRouter();
  const hasSignedInShell = useContext(SignedInWorkspaceContext);
  const access = useRef<WorkspaceAccess>('active');
  const [status, setStatus] = useState<WorkspaceAccess>('active');
  const request = useCallback(async (path: string, init?: RequestInit) => {
    const sessionCheck = path === '/api/me';
    const isBlocked = () => access.current === 'signedOut' || (!sessionCheck && access.current === 'accessLost');
    if (isBlocked()) return null;
    const response = await fetch(path, init);
    if (isBlocked()) return null;
    if (response.status !== 401) return response;

    if (!sessionCheck) {
      // A scoped denial can leave the account signed in to another company.
      access.current = 'accessLost';
      setStatus('accessLost');
    }
    const session = sessionCheck ? response : await fetch('/api/me', { cache: 'no-store' }).catch(() => null);
    if (session?.status === 401 && access.current !== 'signedOut') {
      access.current = 'signedOut';
      setStatus('signedOut');
      if (hasSignedInShell) router.refresh();
    }
    return null;
  }, [hasSignedInShell, router]);

  const checkSession = useCallback(() => {
    void request('/api/me', { cache: 'no-store' }).catch(() => {});
  }, [request]);
  useSessionResume(checkSession);

  return { request, status };
}

export function WorkspaceSignIn() {
  return <p className="ticketPanel" role="status">Sign in to access your company workspace. <Link href="/login">Sign in</Link></p>;
}

export function WorkspaceAccessLost() {
  return <p className="ticketPanel" role="status">You no longer have access to this company workspace.</p>;
}
