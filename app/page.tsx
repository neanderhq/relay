import Link from 'next/link';
import { count as rowsIn, eq } from 'drizzle-orm';
import { getDb } from '../db/client.ts';
import { memberships } from '../db/schema.ts';
import { sessionToken } from '../lib/auth/http.ts';
import { getSession } from '../lib/auth/service.ts';
import { setupIsOpen } from '../lib/auth/setup.ts';
import { queryTickets } from '../lib/tickets/queries.ts';
import { Button } from '../components/ui/button';
import { OpenTickets } from '../components/open-tickets';
import { AlertIcon, ClockIcon, PauseIcon, PersonIcon, TicketIcon } from './house/glyphs';
import { PageHeader } from './house/page-header';
import { StatCards, type Stat } from './house/stat-cards';
import { WorkspaceStartHeading } from './auth-actions';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const current = await getSession(await sessionToken());
  if (!current) {
    const needsSetup = Boolean(process.env.DATABASE_URL) && await setupIsOpen();
    return <main className="workspace">
      <header className="workspaceHeader">
        <div><h1>Neander IT Service Desk</h1><p className="lede">Track tickets, request equipment or find a solution in Knowledge.</p></div>
        <div className="identity" aria-label="Current authentication state">
          <span className="statusDot" aria-hidden="true" />
          <div className="identityDetails">
            <strong>{needsSetup ? 'First time here?' : 'Sign in to Neander IT Service Desk'}</strong>
            <span>{needsSetup ? 'The project owner can set up the company workspace.' : 'Use your Neander IT Service Desk account to access company data.'}</span>
            {needsSetup && <Button asChild><Link href="/setup">Set up Neander IT Service Desk</Link></Button>}
            <Link href="/login">Sign in</Link>
            <Link href="/forgot-password">Forgot your password?</Link>
          </div>
        </div>
      </header>
    </main>;
  }

  const { companyId, role } = current.membership, staff = ['admin', 'it_manager', 'technician'].includes(role);
  const list = (filters: Record<string, string>, pageSize = 1) => queryTickets(companyId, current.user.id, role, { ...filters, pageSize });
  const [open, working, pending, unassigned, resolved, members] = await Promise.all([
    list({ status: 'open' }, 6), list({ status: 'in_progress' }), list({ status: 'pending' }),
    staff ? list({ status: 'open', assigneeId: 'unassigned' }) : null, staff ? null : list({ status: 'resolved' }),
    role === 'admin' ? getDb().select({ total: rowsIn() }).from(memberships).where(eq(memberships.companyId, companyId)) : null,
  ]);
  const stats: Stat[] = [
    { label: 'Open', value: open.total, icon: TicketIcon, tone: 'work', amount: 'Not started yet', href: '/tickets?status=open' },
    { label: 'In progress', value: working.total, icon: ClockIcon, tone: 'time', amount: 'Being worked on', href: '/tickets?status=in_progress' },
    { label: 'Pending', value: pending.total, icon: PauseIcon, tone: 'status', amount: 'Waiting for something', href: '/tickets?status=pending' },
    unassigned
      ? { label: 'Unassigned', value: unassigned.total, icon: PersonIcon, tone: 'attention', amount: 'Open without an assignee', href: '/tickets?status=open&assigneeId=unassigned' }
      : { label: 'Resolved', value: resolved?.total ?? 0, icon: AlertIcon, tone: 'attention', amount: 'Ready for you to check', href: '/tickets?status=resolved' },
  ];
  return <main className="desk">
    <PageHeader title="Overview"><Button asChild><Link href="/tickets#submit-request">New ticket</Link></Button></PageHeader>
    {members && members[0].total < 2 && <section className="desk-panel desk-bulk" aria-label="Get started">
      <div className="mr-auto grid gap-1"><WorkspaceStartHeading /><p>Invite employees to submit requests and IT staff to work the queue.</p></div>
      <Button asChild variant="outline"><Link href="/people">Invite your team</Link></Button>
    </section>}
    <StatCards label="Ticket overview" items={stats} />
    <section className="desk-section"><h2>{staff ? 'Open the longest' : 'Your open tickets'}</h2>
      <OpenTickets rows={open.tickets.map(({ id, subject, type, priority, createdAt }) => ({ id, subject, type, priority, createdAt: createdAt.toISOString() }))} />
    </section>
  </main>;
}
