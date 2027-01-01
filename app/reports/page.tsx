'use client';

import { useEffect, useState } from 'react';
import { MoreMenu, Notice } from '../../components/desk';
import { sentenceLabel } from '../../lib/labels.ts';
import { AlertIcon, CheckCircle, ClockIcon, TicketIcon } from '../house/glyphs';
import { PageHeader } from '../house/page-header';
import { StatCards } from '../house/stat-cards';

type Satisfaction = { responses: number; average: number; positive: number };
type Approvals = { total: number; approved: number; rejected: number; pending: number; byStage: Record<string, number> };
type Data = {
  backlog: number;
  averageAgeHours: number;
  agingBuckets: Record<string, number>;
  workload: Record<string, number>;
  assigneeNames: Record<string, string>;
  groupNames: Record<string, string>;
  workloadByGroup: Record<string, number>;
  resolved: number;
  sla: { responseBreached: number; resolutionBreached: number };
  satisfaction: Satisfaction;
};

const ageBucketLabels: Record<string, string> = {
  under24Hours: 'Under 24 hours',
  from1To7Days: '1–7 days',
  from8To30Days: '8–30 days',
  over30Days: 'Over 30 days',
};

/** One bar per row, each against the largest. */
function Bars({ rows }: { rows: (readonly [string, number])[] }) {
  const most = Math.max(1, ...rows.map(([, value]) => value));
  return <ul className="desk-bars">{rows.map(([name, value]) => <li key={name}><span>{name}</span><span className="tabular-nums">{value}</span><i aria-hidden="true" style={{ '--part': `${value / most * 100}%` } as React.CSSProperties} /></li>)}</ul>;
}

export default function Reports() {
  const [company, setCompany] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [satisfaction, setSatisfaction] = useState<Satisfaction | null>(null);
  const [approvals, setApprovals] = useState<Approvals | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const me = await fetch('/api/me');
        const current = await me.json();
        if (!me.ok) throw new Error('Sign in with IT reporting access.');
        const id = current.user.companyId;
        setCompany(id);

        const urls = ['/api/reports', '/api/reports/satisfaction', '/api/reports/approvals'];
        const responses = await Promise.all(urls.map((path) => fetch(`${path}?companyId=${encodeURIComponent(id)}`)));
        const result = await Promise.all(responses.map((response) => response.json()));
        const denied = responses.findIndex((response) => !response.ok);
        if (denied >= 0) throw new Error(denied === 0 ? 'Reports are available to IT staff, IT managers, and administrators.' : result[denied].error ?? 'Unable to load reports.');

        setData(result[0]);
        setSatisfaction(result[1]);
        setApprovals(result[2]);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Unable to load reports.');
      }
    })();
  }, []);

  const export_ = (path: string) => `/api/reports/export${path}?companyId=${encodeURIComponent(company)}`;
  const people = (rows: Record<string, number>, names: Record<string, string> | undefined, none: string, unknown: string) => Object.entries(rows).map(([key, value]) => [key === 'unassigned' ? none : names?.[key] ?? unknown, value] as const);
  return <main className="desk">
    <PageHeader title="Reports">{data && <MoreMenu label="Export" items={[{ label: 'Download tickets (CSV)', href: export_('') }, { label: 'Download audit log (CSV)', href: export_('/audit') }]} />}</PageHeader>
    <Notice>{message}</Notice>
    {data && <>
      <StatCards label="Ticket report" items={[
        { label: 'Active tickets', value: data.backlog, icon: TicketIcon, tone: 'work', amount: `${data.averageAgeHours < 48 ? `${Math.round(data.averageAgeHours)} hours` : `${Math.round(data.averageAgeHours / 24)} days`} old on average`, href: '/tickets' },
        { label: 'Resolved', value: data.resolved, icon: CheckCircle, tone: 'complete', amount: 'All time', href: '/tickets?status=resolved' },
        { label: 'Late responses', value: data.sla.responseBreached, icon: ClockIcon, tone: 'time', amount: 'Past the SLA target', href: '/tickets' },
        { label: 'Late resolutions', value: data.sla.resolutionBreached, icon: AlertIcon, tone: 'attention', amount: 'Past the SLA target', href: '/tickets' },
      ]} />
      <section className="desk-section"><h2>Workload</h2><div className="desk-columns">
        <div className="desk-panel"><h2>Active tickets by age</h2><Bars rows={Object.entries(data.agingBuckets).map(([key, value]) => [ageBucketLabels[key] ?? key, value] as const)} /></div>
        <div className="desk-panel"><h2>All tickets by assignee</h2><Bars rows={people(data.workload, data.assigneeNames, 'Unassigned', 'Unknown user')} /></div>
        <div className="desk-panel"><h2>All tickets by group</h2><Bars rows={people(data.workloadByGroup, data.groupNames, 'No group', 'Unknown group')} /></div>
      </div></section>
      <section className="desk-section"><h2>Satisfaction and approvals</h2><div className="desk-columns">
        <div className="desk-panel"><h2>Satisfaction</h2>{satisfaction && satisfaction.responses > 0
          ? <dl className="desk-facts"><div><dt>Average</dt><dd>{satisfaction.average.toFixed(1)} of 5</dd></div><div><dt>Positive</dt><dd>{Math.round((satisfaction.positive / satisfaction.responses) * 100)}%</dd></div><div><dt>Responses</dt><dd>{satisfaction.responses}</dd></div></dl>
          : <p className="text-sm text-muted-foreground">No responses yet.</p>}</div>
        <div className="desk-panel"><h2>Approvals</h2>{approvals && approvals.total > 0
          ? <Bars rows={[['Approved', approvals.approved], ['Pending', approvals.pending], ['Rejected', approvals.rejected]]} /> : <p className="text-sm text-muted-foreground">No approvals yet.</p>}</div>
        {approvals && approvals.total > 0 && <div className="desk-panel"><h2>Approvals by step</h2><Bars rows={Object.entries(approvals.byStage).map(([stage, total]) => [sentenceLabel(stage), total] as const)} /></div>}
      </div></section>
    </>}
  </main>;
}
