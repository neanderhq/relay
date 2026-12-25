'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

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
  from1To7Days: '1-7 days',
  from8To30Days: '8-30 days',
  over30Days: 'Over 30 days',
};

const stageLabel = (stage: string) => stage.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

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

  return (
    <main className="ticketWorkspace">
      <Link href="/">← Neander IT Service Desk workspace</Link>
      <h1>Reports</h1>
      <p>Company operational reports and auditable exports.</p>
      {message && <p role="status">{message}</p>}
      {data && (
        <div className="ticketLayout">
          <section className="ticketPanel">
            <h2>Ticket backlog</h2>
            <p>{data.backlog} active tickets · {data.resolved} resolved</p>
            <p>Average age: {data.averageAgeHours.toFixed(1)} hours</p>
            <h3>Ticket age</h3>
            <ul className="ticketList">
              {Object.entries(data.agingBuckets).map(([key, value]) => <li key={key}>{ageBucketLabels[key] ?? key}: {value}</li>)}
            </ul>
          </section>
          <section className="ticketPanel">
            <h2>Workload</h2>
            <h3>By assignee</h3>
            <ul className="ticketList">
              {Object.entries(data.workload).map(([key, value]) => <li key={key}>{key === 'unassigned' ? 'Unassigned' : data.assigneeNames[key] ?? 'Unknown user'}: {value}</li>)}
            </ul>
            <h3>By group</h3>
            <ul className="ticketList">
              {Object.entries(data.workloadByGroup).map(([key, value]) => <li key={key}>{key === 'unassigned' ? 'No group' : data.groupNames?.[key] ?? 'Unknown group'}: {value}</li>)}
            </ul>
          </section>
          <section className="ticketPanel">
            <h2>SLA and satisfaction</h2>
            <p>Response breaches: {data.sla.responseBreached} · Resolution breaches: {data.sla.resolutionBreached}</p>
            <h3>Satisfaction</h3>
            {satisfaction && satisfaction.responses > 0 ? (
              <ul className="ticketList">
                <li>Responses: {satisfaction.responses}</li>
                <li>Average score: {satisfaction.average.toFixed(1)} / 5</li>
                <li>Positive: {((satisfaction.positive / satisfaction.responses) * 100).toFixed(1)}% ({satisfaction.positive} responses)</li>
              </ul>
            ) : <p>No data yet</p>}
          </section>
          <section className="ticketPanel">
            <h2>Approvals</h2>
            {approvals && approvals.total > 0 ? (
              <>
                <ul className="ticketList">
                  <li>Total: {approvals.total}</li>
                  <li>Approved: {approvals.approved}</li>
                  <li>Rejected: {approvals.rejected}</li>
                  <li>Pending: {approvals.pending}</li>
                </ul>
                <h3>By stage</h3>
                <ul className="ticketList">
                  {Object.entries(approvals.byStage).map(([stage, count]) => <li key={stage}>{stageLabel(stage)}: {count}</li>)}
                </ul>
              </>
            ) : <p>No data yet</p>}
          </section>
          <section className="ticketPanel">
            <h2>Export reports</h2>
            <ul>
              <li><a href={`/api/reports/export?companyId=${encodeURIComponent(company)}`}>Download ticket report (CSV)</a></li>
              <li><a href={`/api/reports/export/audit?companyId=${encodeURIComponent(company)}`}>Download audit report (CSV)</a></li>
            </ul>
          </section>
        </div>
      )}
    </main>
  );
}
