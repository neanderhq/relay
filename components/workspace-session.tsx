'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

export function useSessionResume(check: () => void) {
  useEffect(() => {
    let frame = 0;
    function onResume() {
      if (document.visibilityState !== 'visible') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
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
  const [signedOut, setSignedOut] = useState(false);
  const request = useCallback(async (path: string, init?: RequestInit) => {
    const response = await fetch(path, init);
    if (response.status !== 401) return response;
    setSignedOut(true);
    return null;
  }, []);

  const checkSession = useCallback(() => {
    if (!signedOut) void request('/api/me', { cache: 'no-store' }).catch(() => {});
  }, [request, signedOut]);
  useSessionResume(checkSession);

  return { request, signedOut };
}

export function WorkspaceSignIn() {
  return <p className="ticketPanel" role="status">Sign in to access your company workspace. <Link href="/login">Sign in</Link></p>;
}
