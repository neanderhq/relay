import Link from 'next/link';
import SetupForm from './form';
import { AccountPage } from '../house/account';
import { setupIsOpen } from '../../lib/auth/setup.ts';

export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer' } as const;

export default async function SetupPage() {
  if (await setupIsOpen()) return <SetupForm />;
  return <AccountPage title="Your workspace is ready" description="It is already set up. Sign in, or ask your IT administrator to invite you."
    options={<Link data-action="secondary" href="/login">Back to sign in</Link>} />;
}
