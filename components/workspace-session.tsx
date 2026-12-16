'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const SignedInWorkspaceContext = createContext(false);
type WorkspaceAccess = 'active' | 'checking' | 'checkFailed' | 'accessLost' | 'permissionDenied' | 'signedOut';
type DenialStatus = 401 | 403;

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

export function useWorkspaceRequest({ checkForbidden = false } = {}) {
  const router = useRouter();
  const hasSignedInShell = useContext(SignedInWorkspaceContext);
  const access = useRef<WorkspaceAccess>('active');
  const deniedStatus = useRef<DenialStatus>(401);
  const [status, setStatus] = useState<WorkspaceAccess>('active');
  const updateAccess = useCallback((status: WorkspaceAccess) => {
    access.current = status;
    setStatus(status);
    if (status === 'signedOut' && hasSignedInShell) router.refresh();
  }, [hasSignedInShell, router]);

  const verifyAccess = useCallback(async (denial: DenialStatus) => {
    if (access.current !== 'active' && access.current !== 'checkFailed') return;
    const retrying = access.current === 'checkFailed';
    deniedStatus.current = denial;
    updateAccess('checking');
    const session = await fetch('/api/me', { cache: 'no-store' }).catch(() => null);
    if (session?.status === 401) {
      updateAccess('signedOut');
      return;
    }
    if (!session?.ok) {
      updateAccess('checkFailed');
      return;
    }
    if (denial === 401) updateAccess('accessLost');
    else updateAccess(retrying ? 'permissionDenied' : 'active');
    return denial === 403 && !retrying;
  }, [updateAccess]);

  const retrySessionCheck = useCallback(() => {
    void verifyAccess(deniedStatus.current);
  }, [verifyAccess]);

  const request = useCallback(async (path: string, init?: RequestInit) => {
    const sessionCheck = path === '/api/me';
    const isBlocked = () => {
      const current = access.current;
      const canCheckSession = current === 'accessLost' || current === 'permissionDenied';
      return current !== 'active' && !(sessionCheck && canCheckSession);
    };
    if (isBlocked()) return null;
    const response = await fetch(path, init);
    if (isBlocked()) return null;
    const denial = response.status;
    if (denial !== 401 && !(checkForbidden && !sessionCheck && denial === 403)) return response;

    // A scoped denial can leave the account signed in to another company.
    if (sessionCheck) updateAccess('signedOut');
    else if (await verifyAccess(denial)) return response;
    return null;
  }, [checkForbidden, updateAccess, verifyAccess]);

  const checkSession = useCallback(() => {
    void request('/api/me', { cache: 'no-store' }).catch(() => {});
  }, [request]);
  useSessionResume(checkSession);

  return { request, status, retrySessionCheck };
}

export function WorkspaceAccessStatus({ status, retry }: { status: WorkspaceAccess; retry: () => void }) {
  switch (status) {
    case 'signedOut':
      return <p className="ticketPanel" role="status">Sign in to access your company workspace. <Link href="/login">Sign in</Link></p>;
    case 'accessLost':
      return <p className="ticketPanel" role="status">You no longer have access to this company workspace.</p>;
    case 'permissionDenied':
      return <p className="ticketPanel" role="status">People administration access is required.</p>;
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
