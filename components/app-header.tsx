'use client';
import { PageEnter } from '../app/house/motion';
import { AppShell } from '../app/house/app-shell';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

import { useCallback, type ReactNode } from 'react';
import { ProductMark } from './product-mark';
import { Glyph } from './family-sidebar';
import { SignedInWorkspaceContext, useSessionResume } from './workspace-session';

const destinations = [
  ['/', 'Overview', 'M3 10l9-7 9 7v11H3zM9 21v-8h6v8'],
  ['/tickets', 'Tickets', 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v14'],
  ['/catalog', 'Catalog', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  ['/assets', 'Assets', 'M3 4h18v13H3zM12 17v4M8 21h8'],
  ['/problems', 'Problems', 'M12 3l10 18H2zM12 10v4m0 3v.2'],
  ['/changes', 'Changes', 'M4 7h16l-4-4M20 17H4l4 4'],
  ['/people', 'People', 'M4 21v-2a6 6 0 0 1 12 0v2M10 4a4 4 0 1 0 .1 0M17 5q6 3 0 6m1 4q3 1 3 6'],
  ['/knowledge', 'Knowledge', 'M12 6Q6 3 2 5v15q5-2 10 0 5-2 10 0V5q-4-2-10 1v14'],
  ['/reports', 'Reports', 'M3 3v18h18M8 16V9m5 7V4m5 12v-5'],
  ['/settings/sla', 'SLAs', 'M12 3a9 9 0 1 0 .1 0M12 7v6l4 2'],
] as const;

export default function AppHeader({ name, email, role, children }: { name?: string; email?: string; role?: string; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const refreshHome = useCallback(() => router.refresh(), [router]);
  useSessionResume(name && pathname === '/' ? refreshHome : null);
  if (['/login','/setup','/forgot-password','/reset','/invitations'].some(path => pathname === path || pathname.startsWith(path + '/'))) return children;
  const brand = <span className="appBrand"><span data-ui="brand-mark" aria-hidden="true"><ProductMark /></span><span data-ui="brand-name">Neander IT Service Desk</span></span>;
  if (!name) return <><header className="appHeader"><Link href="/">{brand}</Link></header>{children}</>;
  const active = destinations.find(([href]) => pathname === href || pathname.startsWith(href + '/'));
  const links = destinations.map(([href,label,path])=>({href,label,icon:()=> <Glyph path={path}/>}));
  return <AppShell brand={{name:"Neander IT Service Desk",href:"/",mark:<ProductMark/>}}
    workspace={{name:"Service desk"}} link={Link}
    groups={[{caption:"Workspace",items:links.slice(0,6)},{caption:"Resources",items:links.slice(6,9)}]}
    manage={links.slice(9)} current={active?.[0] ?? pathname}
    crumbs={[{label:"Workspace",href:"/"},{label:active?.[1] ?? "Settings"}]}
    account={{name,email:email??"",role:role?.replaceAll("_"," ")??"Member",
      signOut:async()=>{const result=await fetch("/api/auth/sign-out",{method:"POST"});
        if(result.ok) router.refresh(); else window.alert("Could not sign out. Please try again.");}}}>
    <SignedInWorkspaceContext value={true}><PageEnter page={pathname}>{children}</PageEnter></SignedInWorkspaceContext>
  </AppShell>;
}
