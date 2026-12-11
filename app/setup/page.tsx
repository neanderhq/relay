import Link from 'next/link';
import SetupForm from './form';
import { setupIsOpen } from '../../lib/auth/setup.ts';

export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer' } as const;

export default async function SetupPage() {
  if (await setupIsOpen()) return <SetupForm />;
  return <main className="authPage"><section className="authCard"><Link className="brandMark" href="/">Relay</Link><p className="eyebrow">Setup complete</p><h1>Relay is ready</h1><p className="authIntro">A company workspace already exists.</p><Link className="authButtonLink" href="/login">Sign in</Link></section></main>;
}
