import { setupIsOpen } from '../../../../lib/auth/setup.ts';

export async function GET() {
  return Response.json({ setupOpen: await setupIsOpen() });
}

export const dynamic = 'force-dynamic';
