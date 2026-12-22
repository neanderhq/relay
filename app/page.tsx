import Link from 'next/link';
import { sessionToken } from '../lib/auth/http.ts';
import { getSession } from '../lib/auth/service.ts';
import { setupIsOpen } from '../lib/auth/setup.ts';
import { Button } from '../components/ui/button';
import { WorkspaceStartHeading } from './auth-actions';

export const dynamic = 'force-dynamic';

const modules = [
  ['People', 'Manage company users, roles, departments, sites, and groups.', true],
    ['Tickets', 'Incidents and service requests for your company.', true],
  ['Catalog', 'Laptop, software, starter, and leaver requests with ordered approvals.', true],
  ['SLAs', 'Working hours, targets, and escalations for your company.', true],
  ['Assets', 'Equipment, licenses, custody, and service links.', true],
  ['Problems', 'Recurring incidents, root cause, workarounds, and resolution.', true],
  ['Changes', 'Planned, standard, and emergency change approvals.', true],
  ['Knowledge', 'Employee and IT knowledge articles.', true],
  ['Reports', 'Operational reporting and exports.', true],
] as const;

export default async function Home() {
  const current = await getSession(await sessionToken());
  const needsSetup = !current && Boolean(process.env.DATABASE_URL) && await setupIsOpen();
  return <main className="workspace">
    <header className="workspaceHeader">
      <div><p className="eyebrow">Neander IT Service Desk ITSM workspace</p><h1>Work clearly. Resolve reliably.</h1><p className="lede">A shared service desk for your people, requests, and operational work.</p></div>
      <div className="identity" aria-label="Current authentication state">
        <span className={`statusDot ${current ? 'signedIn' : ''}`} aria-hidden="true" />
        <div className="identityDetails">
          {current ? <>
            <strong>{current.publicUser.name}</strong>
            <span>{current.publicUser.role.replace('_', ' ')} · signed in</span>
          </> : <>
            <strong>{needsSetup ? 'First time here?' : 'Sign in to Neander IT Service Desk'}</strong>
            <span>{needsSetup ? 'The project owner can set up the company workspace.' : 'Use your Neander IT Service Desk account to access company data.'}</span>
            {needsSetup && <Button asChild><Link href="/setup">Set up Neander IT Service Desk</Link></Button>}
            <Link href="/login">Sign in</Link>
            <Link href="/forgot-password">Forgot your password?</Link>
          </>}
        </div>
      </div>
    </header>
    {current?.membership.role === 'admin' && <section className="workspaceStart" aria-label="Get started">
      <div><WorkspaceStartHeading /><p>Invite employees to submit requests and IT staff to work the queue.</p></div>
      <Button asChild><Link href="/people">Invite your team</Link></Button>
    </section>}
    {current?.membership.role === 'requester' && <section className="workspaceStart" aria-label="Get IT help">
      <div><h2>Get IT help</h2><p>Send a request and follow replies from your IT team.</p></div>
      <Button asChild><Link href="/tickets#submit-request">Submit a request</Link></Button>
    </section>}
    <section className="moduleGrid" aria-label="Neander IT Service Desk modules">{modules.map(([name, description, ready]) => <article className={`moduleCard ${ready ? 'ready' : 'planned'}`} key={name}><div className="moduleTop"><h2>{name}</h2><span>{ready ? 'Available' : 'Planned'}</span></div><p>{description}</p>{name === 'Tickets' && <Link href="/tickets">Open ticket workspace →</Link>}{name === 'Catalog' && <Link href="/catalog">Open service catalog →</Link>}{name === 'SLAs' && <Link href="/settings/sla">Configure SLA policies →</Link>}{name === 'Assets' && <Link href="/assets">Open asset register →</Link>}{name === 'Problems' && <Link href="/problems">Open problem register →</Link>}{name === 'Changes' && <Link href="/changes">Open change register →</Link>}{name === 'People' && <Link href="/people">Manage people →</Link>}{name === 'Knowledge' && <Link href="/knowledge">Open knowledge →</Link>}{name === 'Reports' && <Link href="/reports">Open reports →</Link>}</article>)}</section>
    {current?.membership.role === 'admin' && <><p><Link href="/settings/recovery">Manage administrator recovery email →</Link></p><p role="status" className="break-all">{process.env.NEANDER_EMAIL_INBOUND_ADDRESS?.trim() ? 'Email requests to ' + process.env.NEANDER_EMAIL_INBOUND_ADDRESS.trim() : 'Email replies are available in the published inbox. You can reply in Neander IT Service Desk now.'}</p></>}
    <footer><span>Neander IT Service Desk</span><span>Private workspace · company-scoped access</span></footer>
  </main>;
}
