'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
type CatalogRequestDetail = {
  request: { itemType: string; status: string; revision: number; formData: Record<string, string> };
  approvals: { id: string; stage: string; decision: string }[];
  tasks: { id: string; title: string; status: string }[];
};

export default function CatalogRequestPage({ params }: { params: Promise<{ requestId: string }> }) {
  const [requestId, setRequestId] = useState(''); const [companyId, setCompanyId] = useState(''); const [data, setData] = useState<CatalogRequestDetail | null>(null); const [message, setMessage] = useState('');
  async function load(id: string, company: string) { const response = await fetch(`/api/catalog/${id}?companyId=${encodeURIComponent(company)}`); const body = await response.json(); if (!response.ok) { setMessage(body.error ?? 'Unable to load request'); return; } setData(body); }
  useEffect(() => { void (async () => { const [{ requestId: id }, me] = await Promise.all([params, fetch('/api/me')]); const user = await me.json(); const company = user.user?.companyId; if (id && company) { setRequestId(id); setCompanyId(company); await load(id, company); } })(); }, [params]);
  async function decide(stage: string, decision: string) { const response = await fetch(`/api/catalog/${requestId}/approvals?companyId=${encodeURIComponent(companyId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage, decision, revision: data?.request.revision, idempotencyKey: `${requestId}-${stage}-${decision}` }) }); const body = await response.json(); setMessage(response.ok ? 'Approval updated.' : body.error ?? 'Unable to update approval'); if (response.ok) await load(requestId, companyId); }
  return <main className="ticketWorkspace"><p className="eyebrow"><Link href="/catalog">← Service catalog</Link></p><header><h1>Catalog request</h1><p className="lede">Approval history and fulfillment stay company-scoped. Requesters can see their own status; private operational details remain staff-only.</p></header>{message && <p className="formMessage">{message}</p>}{data && <div className="ticketLayout"><section className="ticketPanel"><h2>{data.request.itemType.replace('_', ' ')} · {data.request.status.replace('_', ' ')}</h2><dl>{Object.entries(data.request.formData).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl><h3>Approvals</h3><ul className="ticketList">{data.approvals.map((approval) => <li key={approval.id}><div><strong>{approval.stage.replace('_', ' ')}</strong><small>{approval.decision}</small></div>{approval.decision === 'pending' && <button type="button" onClick={() => void decide(approval.stage, 'approved')}>Approve</button>}</li>)}</ul></section><section className="ticketPanel"><h2>Fulfillment checklist</h2>{data.tasks.length ? <ul className="ticketList">{data.tasks.map((task) => <li key={task.id}><div><strong>{task.title}</strong><small>{task.status}</small></div></li>)}</ul> : <p>Tasks appear after both approvals.</p>}</section></div>}</main>;
}
