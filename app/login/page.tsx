import LoginForm from './form';
import { setupIsOpen } from '../../lib/auth/setup.ts';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  return <LoginForm setupOpen={await setupIsOpen()} />;
}
