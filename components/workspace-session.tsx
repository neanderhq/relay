'use client';

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

export function useWorkspaceRequest(checkForbidden = false) {
  const sessionLost = useRef(false);
  const [signedOut, setSignedOut] = useState(false);

  const request = useCallback(async (url: string, init?: RequestInit) => {
    if (sessionLost.current) return null;
    const response = await fetch(url, init);
    // People uses 403 for both missing sessions and insufficient permissions.
    const status = checkForbidden && response.status === 403
      ? (await fetch('/api/me', { cache: 'no-store' })).status
      : response.status;
    if (status === 401) {
      sessionLost.current = true;
      setSignedOut(true);
      return null;
    }
    return response;
  }, [checkForbidden]);

  return { request, signedOut };
}

export function WorkspaceSignIn() {
  return <p role="status"><Link href="/login">Sign in</Link> to access your company workspace.</p>;
}
