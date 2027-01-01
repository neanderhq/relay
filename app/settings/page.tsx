import { redirect } from 'next/navigation';
import { sessionToken } from '../../lib/auth/http.ts';
import { getSession } from '../../lib/auth/service.ts';
import { roleName } from '../../lib/labels.ts';
import { PageHeader } from '../house/page-header';
import { SettingRow, SettingRows } from '../house/setting-row';
import { RecoveryEmail } from './recovery-email';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const current = await getSession(await sessionToken());
  if (!current) redirect('/login?next=/settings');
  const inbox = process.env.NEANDER_EMAIL_INBOUND_ADDRESS?.trim();
  return <main className="desk">
    <PageHeader title="Settings" />
    <section className="desk-section"><h2>You</h2>
      <SettingRows>
        <SettingRow id="name" label="Name">{current.publicUser.name}</SettingRow>
        <SettingRow id="email" label="Email" help="You sign in with this address.">{current.publicUser.email}</SettingRow>
        <SettingRow id="role" label="Role">{roleName(current.membership.role)}</SettingRow>
      </SettingRows>
    </section>
    {current.membership.role === 'admin' && <section className="desk-section"><h2>Workspace</h2>
      <SettingRows>
        <SettingRow id="inbox" label="Requests by email" help="Email sent to this address becomes a ticket.">{inbox || 'Available once the app is published'}</SettingRow>
        <RecoveryEmail companyId={current.membership.companyId} />
      </SettingRows>
    </section>}
  </main>;
}
