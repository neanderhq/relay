import Link from 'next/link';
import type { ReactNode } from 'react';

export default function AuthFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className="authPage"><div className={wide ? 'authColumn setupCard' : 'authColumn'}>
    <Link className="brandMark" href="/" aria-label="Relay home"><span className="brandIcon" aria-hidden="true">R</span><span>Relay</span></Link>
    <section className="authCard">{children}</section>
    <p className="authTagline">Requests, incidents and assets in one service desk.</p>
  </div></main>;
}
