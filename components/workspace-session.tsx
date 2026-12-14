'use client';

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

export function useWorkspaceRequest(verifyForbidden = false) {
  const revoked = useRef(false);
  const [signedOut, setSignedOut] = useState(false);

  const request = useCallback(async (url: string, init?: RequestInit) => {
    if (revoked.current) return null;
    const response = await fetch(url, init);
    // People returns 403 for both a missing session and insufficient permissions.
    const status = verifyForbidden && response.status === 403
      ? (await fetch('/api/me', { cache: 'no-store' })).status
      : response.status;
    if (status === 401) {
      revoked.current = true;
      setSignedOut(true);
    }
    return revoked.current ? null : response;
  }, [verifyForbidden]);

  return { request, signedOut };
}

export function WorkspaceSignIn() {
  return <p role="status"><Link href="/login">Sign in</Link> to access your company workspace.</p>;
}
