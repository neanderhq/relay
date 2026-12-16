'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const SignedInWorkspaceContext = createContext(false);
type WorkspaceAccess = 'active' | 'checking' | 'checkFailed' | 'accessLost' | 'signedOut';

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
  const updateAccess = useCallback((status: WorkspaceAccess) => {
    access.current = status;
    setStatus(status);
    if (status === 'signedOut' && hasSignedInShell) router.refresh();
  }, [hasSignedInShell, router]);

  const verifyAccess = useCallback(async () => {
    if (access.current !== 'active' && access.current !== 'checkFailed') return;
    updateAccess('checking');
    const session = await fetch('/api/me', { cache: 'no-store' }).catch(() => null);
    if (session?.status === 401) updateAccess('signedOut');
    else if (session?.ok) updateAccess('accessLost');
    else updateAccess('checkFailed');
  }, [updateAccess]);

  const request = useCallback(async (path: string, init?: RequestInit) => {
    const sessionCheck = path === '/api/me';
    const isBlocked = () => access.current !== 'active' && !(sessionCheck && access.current === 'accessLost');
    if (isBlocked()) return null;
    const response = await fetch(path, init);
    if (isBlocked()) return null;
    if (response.status !== 401) return response;

    // A scoped denial can leave the account signed in to another company.
    if (sessionCheck) updateAccess('signedOut');
    else await verifyAccess();
    return null;
  }, [updateAccess, verifyAccess]);

  const checkSession = useCallback(() => {
    void request('/api/me', { cache: 'no-store' }).catch(() => {});
  }, [request]);
  useSessionResume(checkSession);

  return { request, status, verifyAccess };
}

export function WorkspaceAccessStatus({ status, retry }: { status: WorkspaceAccess; retry: () => void }) {
  switch (status) {
    case 'signedOut':
      return <p className="ticketPanel" role="status">Sign in to access your company workspace. <Link href="/login">Sign in</Link></p>;
    case 'accessLost':
      return <p className="ticketPanel" role="status">You no longer have access to this company workspace.</p>;
    case 'checking':
      return <p className="ticketPanel" role="status">Checking your session…</p>;
    case 'checkFailed':
      return <div className="ticketPanel">
        <p role="status">Unable to check your session.</p>
        <button type="button" onClick={retry}>Retry session check</button>
      </div>;
    case 'active':
      return null;
  }
}
