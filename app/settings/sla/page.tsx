'use client';
import { useEffect, useState } from 'react';
import { Choice, count, errorMessage, Field, FormPanel, Notice, Records } from '../../../components/desk';
import { Button } from '../../../components/ui/button';
import { Plus } from '../../house/glyphs';
import { PageHeader } from '../../house/page-header';
type Target = { firstResponseSeconds: number; resolutionSeconds: number };
type Policy = { id: string; name: string; timezone: string; active: boolean; targets: Record<string, Target>; workingHours: Record<string, { start: string; end: string }[]> };
const priorities = ['p1','p2','p3','p4'];
const times = Array.from({ length: 96 }, (_, quarter) => {
  const time = new Date(quarter * 900000);
  return [time.toISOString().slice(11, 16), time.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })] as const;
});

export default function SlaSettingsPage() {
  const [companyId,setCompanyId]=useState(''); const [policies,setPolicies]=useState<Policy[]>([]); const [rules,setRules]=useState<{id:string;name:string;priority:string|null}[]>([]); const [name,setName]=useState(''); const [timezone,setTimezone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone); const [targets,setTargets]=useState<Record<string,Target>>({p1:{firstResponseSeconds:900,resolutionSeconds:14400},p2:{firstResponseSeconds:3600,resolutionSeconds:28800},p3:{firstResponseSeconds:14400,resolutionSeconds:172800},p4:{firstResponseSeconds:28800,resolutionSeconds:432000}}); const [start,setStart]=useState('09:00'); const [end,setEnd]=useState('17:00'); const [message,setMessage]=useState(''); const [error,setError]=useState(''); const [busy,setBusy]=useState(false); const [open,setOpen]=useState(false); const [manager,setManager]=useState(false);
  async function load(id=companyId) { if(!id)return; const [p,r]=await Promise.all([fetch(`/api/sla/policies?companyId=${encodeURIComponent(id)}`),fetch(`/api/sla/routing?companyId=${encodeURIComponent(id)}`)]); const pd=await p.json(),rd=await r.json(); if(!p.ok||!r.ok) throw new Error(pd.error??rd.error??'Unable to load SLA settings'); setPolicies(pd.policies??[]);setRules(rd.rules??[]); }
  useEffect(()=>{void(async()=>{try{const r=await fetch('/api/me');const d=await r.json();if(!r.ok)throw new Error('Sign in with SLA administration access.');const id=d.user.companyId;setCompanyId(id);setManager(['admin','it_manager'].includes(d.user.role));await load(id);}catch(e){setError(errorMessage(e,'Unable to load SLA settings.'));}})();},[]);
  async function create(){setBusy(true);setError('');setMessage('');try{const windows:Record<string,{start:string;end:string}[]>={0:[],1:[{start,end}],2:[{start,end}],3:[{start,end}],4:[{start,end}],5:[{start,end}],6:[]};const r=await fetch(`/api/sla/policies?companyId=${encodeURIComponent(companyId)}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name,timezone,targets,workingHours:windows})});const d=await r.json();if(!r.ok)throw new Error(d.error??'Unable to save the policy.');setMessage('Policy saved.');await load();return true;}catch(e){setError(errorMessage(e,'Unable to save the policy.'));return false;}finally{setBusy(false);}}
  const zones = Intl.supportedValuesOf('timeZone'), known = zones.includes(timezone) ? zones : [timezone, ...zones];
  const length = (seconds = 0) => seconds % 86400 === 0 && seconds ? count(seconds / 86400, 'day') : seconds % 3600 === 0 && seconds ? count(seconds / 3600, 'hour') : `${Math.round(seconds / 60)} min`;
  return <main className="desk">
    <PageHeader title="SLAs" metadata="How fast tickets should get a first response and a resolution.">{manager && <Button disabled={!companyId} onClick={() => { setError(''); setMessage(''); setOpen(true); }}><Plus />New policy</Button>}</PageHeader>
    <Notice>{message || (!open && error)}</Notice>
    {(policies.length > 0 || open || !error) && <><Records label="Policies" rows={policies} empty="No policies yet. Add one to set targets." columns={[
      { head: count(policies.length, 'policy', 'policies'), cell: (p) => <><span>{p.name}</span><small>{p.timezone.replaceAll('_', ' ')}{p.active ? '' : ' · Off'}</small></> },
      ...priorities.map((key) => ({ head: key.toUpperCase(), ...(key === 'p1' ? {} : { from: 'sm' as const }), cell: (p: Policy) => <span className="grid"><span>{length(p.targets?.[key]?.firstResponseSeconds)}</span><small className="text-xs text-muted-foreground">{length(p.targets?.[key]?.resolutionSeconds)}</small></span> })),
    ]} />
    {policies.length > 0 && <p className="text-xs text-muted-foreground">First response on top, resolution below. A ticket keeps the policy it started with.</p>}
    <section className="desk-section"><h2>Routing rules</h2>
      <Records label="Routing rules" rows={rules} empty="No routing rules. New tickets start without a group." columns={[{ head: count(rules.length, 'rule'), cell: (rule) => <span>{rule.name}</span> }, { head: 'Priority', cell: (rule) => rule.priority?.toUpperCase() ?? 'All' }]} />
    </section></>}
    <FormPanel open={open} close={() => setOpen(false)} title="New policy" submit="Save policy" busy={busy} error={error} onSubmit={create}>
      <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Business hours" />
      <Choice label="Time zone" value={timezone} onChange={setTimezone} options={known.map((zone) => [zone, zone.replaceAll('_', ' ')] as const)} />
      <div className="desk-part"><h3>Business hours, Monday to Friday</h3><div className="grid grid-cols-2 gap-3"><Choice label="Start" required value={start} onChange={setStart} options={times} /><Choice label="End" required value={end} onChange={setEnd} options={times} /></div></div>
      <div className="desk-part"><h3>Targets in minutes</h3>{priorities.map((p) => <div className="grid grid-cols-2 gap-3" key={p}>
        <Field label={`${p.toUpperCase()} response`} type="number" min="0" required value={targets[p].firstResponseSeconds / 60} onChange={(e) => setTargets({ ...targets, [p]: { ...targets[p], firstResponseSeconds: Number(e.target.value) * 60 } })} />
        <Field label={`${p.toUpperCase()} resolution`} type="number" min="0" required value={targets[p].resolutionSeconds / 60} onChange={(e) => setTargets({ ...targets, [p]: { ...targets[p], resolutionSeconds: Number(e.target.value) * 60 } })} /></div>)}</div>
    </FormPanel>
  </main>;
}
