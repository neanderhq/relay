import { ProductMark } from './product-mark';
import Link from 'next/link';
import type { ReactNode } from 'react';

export default function AuthFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className="authPage"><div className={wide ? 'authColumn setupCard' : 'authColumn'}>
    <Link className="brandMark" href="/" aria-label="Neander IT Service Desk home"><span data-ui="brand-mark" data-auth="" aria-hidden="true"><ProductMark /></span><span data-ui="brand-name">Neander IT Service Desk</span></Link>
    <section className="authCard">{children}</section>
    <p className="authTagline">Requests, incidents and assets in one service desk.</p>
  </div></main>;
}
