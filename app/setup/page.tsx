import Link from 'next/link';
import SetupForm from './form';
import AuthFrame from '../../components/auth-frame';
import { setupIsOpen } from '../../lib/auth/setup.ts';

export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer' } as const;

export default async function SetupPage() {
  if (await setupIsOpen()) return <SetupForm />;
  return <AuthFrame><h1>Neander IT Service Desk is ready</h1><p className="authIntro">A company workspace already exists.</p><Link className="authButtonLink" href="/login">Sign in</Link></AuthFrame>;
}
