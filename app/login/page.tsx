import { redirect } from 'next/navigation';
import LoginForm from './form';
import { sessionToken } from '../../lib/auth/http.ts';
import { getSession } from '../../lib/auth/service.ts';
import { setupIsOpen } from '../../lib/auth/setup.ts';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  if (await getSession(await sessionToken())) redirect('/');
  return <LoginForm setupOpen={await setupIsOpen()} />;
}
