'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const SignedInWorkspaceContext = createContext(false);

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
  const invalidated = useRef(false);
  const [signedOut, setSignedOut] = useState(false);
  const request = useCallback(async (path: string, init?: RequestInit) => {
    if (invalidated.current) return null;
    const response = await fetch(path, init);
    if (invalidated.current) return null;
    if (response.status !== 401) return response;
    invalidated.current = true;
    setSignedOut(true);
    if (hasSignedInShell) router.refresh();
    return null;
  }, [hasSignedInShell, router]);

  const checkSession = useCallback(() => {
    if (!signedOut) void request('/api/me', { cache: 'no-store' }).catch(() => {});
  }, [request, signedOut]);
  useSessionResume(checkSession);

  return { request, signedOut };
}

export function WorkspaceSignIn() {
  return <p className="ticketPanel" role="status">Sign in to access your company workspace. <Link href="/login">Sign in</Link></p>;
}
