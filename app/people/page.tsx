'use client';
import { ModalHead, modalClass, drawerForm, DrawerBody, DrawerFooter } from "../../components/modal-parts";
import { Dialog, DialogTrigger, DialogClose, DialogContent } from "../../components/ui/dialog";
import { Select, SelectTrigger, SelectContent, SelectValue, SelectItem } from "../../components/ui/select";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Plus } from "../house/glyphs";
import { ListSearch, MoreMenu, count } from "../../components/desk";
import { InitialsAvatar } from "../house/initials-avatar";
import { PageHeader } from "../house/page-header";
import { RecordDrawer } from "../house/record-drawer";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { WorkspaceAccessStatus, useWorkspaceRequest } from '../../components/workspace-session';
import { clearDraft, draftStorageKey, getDraftStorage, readDraft, writeDraft } from '../../lib/drafts.ts';
const inviteRoles = [
  ['requester', 'Employee · submit and track requests'],
  ['approver', 'Approver · review assigned requests'],
  ['technician', 'Technician · work the IT queue'],
  ['it_manager', 'IT manager · manage service operations'],
  ['admin', 'Administrator · manage the workspace'],
] as const;

type Person = { id: string; name: string; email: string; role: string; active: boolean; awaitingInvitation: boolean; canCancelInvitation: boolean; groupId: string | null; managerId: string | null };
type Batch = { id: string; appliedAt: string | null; rows: { row: number; values: string[]; errors: string[] }[] };
export default function PeoplePage() {
  const { request, status, retrySessionCheck } = useWorkspaceRequest({ checkForbidden: true });
  const [actor, setActor] = useState({id:"", role:""});
  const [panel, setPanel] = useState("");
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const [descending, setDescending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [directoryKey, setDirectoryKey] = useState('');
  const [directory, setDirectory] = useState<Record<string, string>>({});
  const [company, setCompany] = useState(''); const [people, setPeople] = useState<Person[]>([]); const [groups, setGroups] = useState<{ id: string; name: string; sensitive: boolean }[]>([]);
  const [message, setMessage] = useState(''); const [csv, setCsv] = useState(''); const [batch, setBatch] = useState<Batch | null>(null); const [replacement, setReplacement] = useState('');
  const load = useCallback(async (id: string) => {
    const response = await request(`/api/people?companyId=${id}`);
    if (!response) return false;
    if (response.status === 403) {
      setCompany('');
      setMessage('People administration access is required.');
      return false;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'Unable to load people.');
    setPeople(data.people);
    setGroups(data.groups);
    return true;
  }, [request]);

  useEffect(() => {
    async function openDirectory() {
      const response = await request('/api/me', { cache: 'no-store' });
      if (!response) return;
      if (!response.ok) throw new Error('Unable to check your session.');
      const { user } = await response.json();
      if (!await load(user.companyId)) return;
      const key = draftStorageKey(user.id, `directory:${user.companyId}`);
      setDirectory(readDraft(getDraftStorage('sessionStorage'), key));
      setDirectoryKey(key);
      setActor({id:user.id, role:user.role});
      setCompany(user.companyId);
    }
    void openDirectory().catch((error: Error) => setMessage(error.message));
  }, [load, request]);

  async function post(path: string, body: unknown, method = 'POST') {
    if (!company || busy) return null;
    setBusy(true);
    setMessage('');
    try {
      const response = await request(`/api/people${path}?companyId=${company}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response) return null;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to save');
      setMessage(path === '/invitations'
        ? data.mailConfigured ? 'Saved. The invitation email is queued for delivery.' : 'Invitation saved. Ask the project owner to configure email delivery.'
        : 'Saved.');
      await load(company).catch(() => setMessage('Saved. Unable to refresh the directory.'));
      return data;
    } catch (error) {
      setMessage(String(error));
      return null;
    } finally { setBusy(false); }
  }

  function saveDirectory(fields: Record<string, string>) {
    writeDraft(getDraftStorage('sessionStorage'), directoryKey, fields);
    setDirectory(fields);
  }

  async function createDirectoryRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const saved = await post('', { type: fields.get('type'), name: fields.get('name'), sensitive: fields.has('sensitive') });
    const current = new FormData(form);
    if (saved && ['type', 'name', 'sensitive'].every((key) => fields.get(key) === current.get(key))) {
      clearDraft(getDraftStorage('sessionStorage'), directoryKey);
      setDirectory({});
      setOpened(false);
    }
  }

  const [inviting,setInviting] = useState(false);
  const [sending,setSending] = useState(false);
  const [role,setRole] = useState<string>("requester");
  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (sending) return;
    setSending(true);
    try {
      if (await post('/invitations', Object.fromEntries(new FormData(form)))) setInviting(false);
    } finally { setSending(false); }
  }

  const ready = status === "active" && !!company;
  const names = new Map(people.map(p => [p.id,p.name || p.email]));
  const teams = new Map(groups.map(g => [g.id,g.name]));
  const selected = people.find(p => p.id === panel);
  const roleLabel = (role:string) => inviteRoles.find(([id])=>id===role)?.[1].split(" · ")[0] ?? role;
  const state = (p:Person) => p.awaitingInvitation ? "Invitation required" : p.active ? "Active" : "Inactive";
  const rows = people.filter(p => [p.name,p.email,roleLabel(p.role),teams.get(p.groupId ?? ""),names.get(p.managerId ?? "")]
    .join(" ").toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => (a.name || a.email).localeCompare(b.name || b.email) * (descending ? -1 : 1));
  function show(key:string) {
    if (busy) return;
    setMessage(""); setReplacement(""); setConfirm(""); setPanel(key); setOpened(true);
  }
  const canEdit = selected && (actor.role === "admin" || (actor.role === "it_manager" && ["requester","approver","technician"].includes(selected.role)));
  const lastAdmin = selected?.role === "admin" && people.filter(p=>p.active && p.role==="admin").length===1;
  function choice(label:string, value:string, options:{id:string;name:string}[], change:(id:string)=>void, empty?:string) {
    return <div className="grid gap-2 text-sm">
      <label className="font-medium" htmlFor={"field-"+label}>{label}</label>
      <Select disabled={busy} value={value || "none"} onValueChange={id=>{setConfirm("");change(id==="none"?"":id);}}>
        <SelectTrigger className="w-full" id={"field-"+label}><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {empty && <SelectItem value="none">{empty}</SelectItem>}
          {options.map(o=><SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  }
  const notice = message && <p role="status" className="text-sm">{message}</p>;
  return <main className="desk">
    <PageHeader title="People">
      {ready && <>
        <ListSearch label="Search people" value={search} onChange={setSearch}/>
        <MoreMenu items={[{label:"Import CSV",run:()=>show("import")},{label:"New department, site or group",run:()=>show("create")}]}/>
        <Dialog open={inviting} onOpenChange={next=>{ if(!sending){ if(next){setRole("requester");setMessage("");}setInviting(next); } }}>
      <DialogTrigger asChild><Button><Plus/>Invite person</Button></DialogTrigger>
      <DialogContent className={modalClass}>
        <ModalHead title="Invite person" description="They get a personal link that expires in 48 hours." />
        <form className={drawerForm} onSubmit={invite}>
          <DrawerBody>
            <label className="grid gap-2 text-sm font-medium">Email<Input name="email" type="email" autoComplete="email" required /></label>
            <div className="grid gap-2"><label className="text-sm font-medium" htmlFor="invitation-role">Role</label>
              <Select name="role" value={role} onValueChange={setRole}>
                <SelectTrigger className="w-full" id="invitation-role" aria-describedby="role-info"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">{inviteRoles.filter(([value])=>actor.role==="admin" || !["it_manager","admin"].includes(value)).map(([value,title])=><SelectItem key={value} value={value}>{title.split(" · ")[0]}</SelectItem>)}</SelectContent>
              </Select>
              <p id="role-info" className="text-xs text-muted-foreground">{inviteRoles.find(([value])=>value===role)?.[1].split(" · ")[1]}</p>
            </div>
            {message && <p role="status">{message}</p>}
          </DrawerBody>
          <DrawerFooter><DialogClose asChild><Button type="button" variant="outline" disabled={sending}>Cancel</Button></DialogClose>
            <Button type="submit" disabled={!company||sending}>{sending?"Sending…":"Send invitation"}</Button>
          </DrawerFooter>
        </form>
      </DialogContent>
    </Dialog>
      </>}
    </PageHeader>
    {status !== "active" ? <WorkspaceAccessStatus status={status} retry={retrySessionCheck} /> :
      !company ? <p role="status">{message || "Loading People…"}</p> : !opened && !inviting && notice}
    {ready && <>
      <div data-table-frame="" role="region" aria-label="Directory" className="min-w-0 overflow-auto">
        <Table aria-label="People">
          <TableHeader><TableRow>
            <TableHead aria-sort={descending?"descending":"ascending"}><Button variant="ghost" size="sm" onClick={()=>setDescending(!descending)}>{count(rows.length,"person","people")} {descending?"↓":"↑"}</Button></TableHead>
            <TableHead className="hidden sm:table-cell">Role</TableHead><TableHead>Status</TableHead>
            <TableHead className="hidden lg:table-cell">Manager</TableHead><TableHead className="hidden lg:table-cell">Group</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map(p=><TableRow key={p.id} data-record-row="" className="cursor-pointer" onClick={e=>{
              e.currentTarget.querySelector("button")?.focus(); show(p.id);
            }}>
              <TableCell><button type="button" aria-haspopup="dialog" data-slot="member-trigger" className="flex cursor-pointer items-center gap-3 text-left">
                <InitialsAvatar id={p.id} name={p.name || p.email} size="small" />
                <span className="grid max-w-[45vw] sm:max-w-xs">
                  <span className="truncate font-medium">{p.name || p.email}</span>
                  {p.name && <span className="truncate text-xs text-muted-foreground">{p.email}</span>}
                  <span className="text-xs text-muted-foreground sm:hidden">{roleLabel(p.role)}</span>
                </span>
              </button></TableCell>
              <TableCell className="hidden sm:table-cell">{roleLabel(p.role)}</TableCell><TableCell>{state(p)}</TableCell>
              <TableCell className="hidden lg:table-cell">{names.get(p.managerId ?? "") || "—"}</TableCell>
              <TableCell className="hidden lg:table-cell">{teams.get(p.groupId ?? "") || "—"}</TableCell>
            </TableRow>)}
          </TableBody>
        </Table>
        {!rows.length && <p role="status" className="p-6 text-center text-sm">No people found</p>}
      </div>
      <RecordDrawer open={opened} close={()=>setOpened(false)} saving={busy}
        title={panel==="create"?"New department, site or group":panel==="import"?"Import employees":selected?.name || selected?.email || "Member"}
        footer={panel==="create" && <><Button type="button" variant="outline" disabled={busy} onClick={()=>setOpened(false)}>Cancel</Button><Button type="submit" form="directory-form" disabled={busy}>Create</Button></>}>
        <div className="grid gap-5 text-sm">
          {notice}
          {panel==="create" && <form id="directory-form" method="post" className="grid gap-5" onSubmit={createDirectoryRecord}>
            {choice("Type",directory.type ?? "department",["Department","Site","Group"].map(name=>({name,id:name.toLowerCase()})),type=>saveDirectory({...directory,type}))}
            <input type="hidden" name="type" value={directory.type ?? "department"}/>
            <label className="grid gap-2">Name<Input name="name" required value={directory.name ?? ""} onChange={e=>saveDirectory({...directory,name:e.target.value})}/></label>
            <label className="flex gap-2"><input name="sensitive" type="checkbox" checked={directory.sensitive==="on"} onChange={e=>saveDirectory({...directory,sensitive:e.target.checked?"on":""})}/>Sensitive group (only its technicians and managers only)</label>
          </form>}
          {panel==="import" && <>
            <label className="grid gap-2">Employee CSV
              <span className="text-muted-foreground">Headers: email,name,role,department,site,group</span>
              <textarea aria-label="Employee CSV" className="rounded-md border border-input p-3" rows={8} disabled={busy} value={csv} onChange={e=>{setCsv(e.target.value);setBatch(null);setMessage("");}}/>
            </label>
            <Button disabled={busy || !csv.trim()} onClick={async()=>{
              const d=await post("",{type:"import",csv,idempotencyKey:crypto.randomUUID()}); if(d){setBatch(d.batch);setMessage("Preview only. No employees created.");}
            }}>Preview import</Button>
            {batch && <>
              <ul>{batch.rows.map(r=><li key={r.row}>Row {r.row}: {r.values[0]} — {r.errors.join("; ") || "Ready"}</li>)}</ul>
              <Button disabled={busy || !!batch.appliedAt || !batch.rows.length || batch.rows.some(r=>r.errors.length)} onClick={async()=>{
                const d=await post("",{type:"apply_import",batchId:batch.id}); if(d)setBatch(d.batch);
              }}>{batch.appliedAt?"Imported":"Apply import"}</Button>
            </>}
          </>}
          {selected && <>
            <p className="break-all">{selected.email}</p>
            <p>{roleLabel(selected.role)} · {state(selected)}</p>
            {canEdit ? <>
              {choice("Manager",selected.managerId ?? "",people.filter(p=>p.active && p.id!==selected.id),id=>void post("/"+selected.id,{managerId:id || null},"PATCH"),"Not assigned")}
              {choice("Group",selected.groupId ?? "",groups.map(g=>({...g,name:g.name+(g.sensitive?" (sensitive)":"")})),id=>void post("/"+selected.id,{groupId:id || null},"PATCH"),"None")}
              {selected.canCancelInvitation && <Button variant="outline" disabled={busy} onClick={()=>setConfirm("Cancel invitation")}>Cancel invitation</Button>}
              {(selected.awaitingInvitation || selected.active) && !lastAdmin && <>
                {choice("Reassign records to",replacement,people.filter(p=>p.active && p.id!==selected.id && ["admin","it_manager","technician"].includes(p.role)),setReplacement,actor.id!==selected.id?"Me":"Choose staff")}
                {selected.awaitingInvitation && <Button variant="outline" disabled={busy} onClick={()=>setConfirm("Reassign records")}>Reassign records</Button>}
                {selected.active && <Button variant="outline" disabled={busy || (actor.id===selected.id && !replacement)} onClick={()=>setConfirm("Deactivate and reassign")}>Deactivate and reassign</Button>}
              </>}
              {lastAdmin && <p>The workspace needs at least one active administrator.</p>}
              {confirm && <div role="group" aria-label="Confirm action" className="grid gap-3">
                <p>{confirm} for {selected.name || selected.email}?</p>
                <Button variant="outline" disabled={busy} onClick={()=>setConfirm("")}>Cancel</Button>
                <Button variant="destructive" disabled={busy} onClick={async()=>{
                  const action=confirm==="Cancel invitation"?{cancelInvitation:true}:{
                    ...(confirm==="Reassign records"?{reassignOnly:true}:{active:false}),reassignTo:replacement || undefined};
                  if(await post("/"+selected.id,action,"PATCH")) setOpened(false);
                }}>Confirm {confirm.toLowerCase()}</Button>
              </div>}
            </> : <p>Manager: {names.get(selected.managerId ?? "") || "Not assigned"} · Group: {teams.get(selected.groupId ?? "") || "None"}</p>}
          </>}
        </div>
      </RecordDrawer>
    </>}
  </main>;
}
