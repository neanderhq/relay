'use client';

import { DropdownMenu } from 'radix-ui';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

export function WorkspaceStartHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!sessionStorage.getItem('relay-focus-new-workspace')) return;
    sessionStorage.removeItem('relay-focus-new-workspace');
    heading.current?.focus();
  }, []);
  return <h2 ref={heading} tabIndex={-1}>Bring your team into Neander IT Service Desk</h2>;
}

export default function SignOutButton({ name, email, role }: { name: string; email?: string; role?: string }) {
  const router = useRouter();
  async function signOut() {
    await fetch('/api/auth/sign-out', { method: 'POST' });
    router.refresh();
  }
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger data-ui="account" aria-label={`${initials} Account menu for ${name}`}>
      <span aria-hidden="true" data-ui="avatar">{initials}</span>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" fill="none" strokeWidth="1.5" /></svg>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="family-menu" align="end" sideOffset={8} collisionPadding={16}>
        <DropdownMenu.Label><strong data-account-name>{name}</strong>{email && <small data-account-email>{email}</small>}<small>{role?.replaceAll('_', ' ')}</small></DropdownMenu.Label>
          <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={signOut}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
          </svg><span>Sign out</span></DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
