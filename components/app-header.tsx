'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

// Sign-in screens carry their own centered brand in AuthFrame.
const authPaths = ['/login', '/setup', '/forgot-password', '/reset', '/invitations'];

export default function AppHeader() {
  const pathname = usePathname() ?? '/';
  if (authPaths.some((path) => pathname === path || pathname.startsWith(path + '/'))) return null;
  return <header className="appHeader">
    <Link className="appBrand" href="/"><span className="appBrandMark" aria-hidden="true">R</span><span>Relay</span></Link>
  </header>;
}
