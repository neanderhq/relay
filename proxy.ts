import { NextResponse, type NextRequest } from 'next/server.js';

// Browser session APIs are scoped to this app, including sibling hosted apps.
// These callbacks authenticate their own Bearer token and do not use cookies.
const tokenCallbacks = new Set(['/api/mail/inbound', '/api/jobs/tick', '/api/auth/recovery/break-glass']);
export function proxy(request: NextRequest) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || tokenCallbacks.has(request.nextUrl.pathname)) return NextResponse.next();
  const expected = new URL(process.env.RELAY_PUBLIC_URL ?? 'http://localhost:3000').origin;
  if (request.headers.get('origin') !== expected || request.headers.get('sec-fetch-site') === 'cross-site') {
    return Response.json({ error: 'Open Relay from its configured address and try again.' }, { status: 403 });
  }
  return NextResponse.next();
}
export const config = { matcher: '/api/:path*' };
