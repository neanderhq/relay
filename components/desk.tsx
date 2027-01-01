'use client';

// The parts the service desk pages share: fields, filters, lists and the two ways to open a form.
import Link from 'next/link';
import { DropdownMenu } from 'radix-ui';
import { createContext, useContext, useId, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { Ellipsis, Search } from '../app/house/glyphs';
import { InitialsAvatar } from '../app/house/initials-avatar';
import { RecordDrawer } from '../app/house/record-drawer';
import { sentenceLabel } from '../lib/labels.ts';
import { DrawerBody, DrawerFooter, drawerForm, modalClass, ModalHead } from './modal-parts';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent } from './ui/dialog';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

export type Option = readonly [value: string, label: string];
const Changed = createContext<() => void>(() => {});

export async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `Request failed (${response.status})`), { status: response.status });
  return data;
}

export const errorMessage = (error: unknown, fallback: string) => {
  if (!(error instanceof Error)) return fallback;
  return (error as Error & { status?: number }).status === 409 ? `${error.message}. Reload the page and try again.`.replace('..', '.') : error.message;
};

/** One choice from a list, with its label above. The form receives the chosen value under `name`. */
export function Choice({ label, name, options, value, initial = '', placeholder = 'Select', onChange, disabled, required, help, hidden }: {
  label: string; name?: string; options: readonly Option[]; value?: string; initial?: string; placeholder?: string
  onChange?: (value: string) => void; disabled?: boolean; required?: boolean; help?: ReactNode; /** The label is read out but not shown. */ hidden?: boolean
}) {
  const id = useId(), changed = useContext(Changed);
  const [own, setOwn] = useState(initial);
  const current = value ?? own, hasEmpty = options.some(([key]) => !key);
  return <div className="grid min-w-0 gap-2 text-sm">
    <label className={hidden ? 'sr-only' : 'font-medium'} htmlFor={id}>{label}</label>
    <Select disabled={disabled} required={required} value={current || (hasEmpty ? 'none' : '')} onValueChange={next => {
      if (!next) return;
      const picked = next === 'none' ? '' : next;
      setOwn(picked); changed(); onChange?.(picked);
    }}>
      <SelectTrigger className="w-full" id={id} aria-describedby={help ? id + '-help' : undefined}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent position="popper">{options.map(([key, text]) => <SelectItem key={key} value={key || 'none'}>{text}</SelectItem>)}</SelectContent>
    </Select>
    {name && <input type="hidden" name={name} value={current} />}
    {help && <p id={id + '-help'} className="text-xs text-muted-foreground">{help}</p>}
  </div>;
}

export function Field({ label, help, ...props }: ComponentProps<typeof Input> & { label: string; help?: ReactNode }) {
  const id = useId();
  return <div className="grid min-w-0 gap-2 text-sm"><label className="font-medium" htmlFor={id}>{label}</label>
    <Input id={id} aria-describedby={help ? id + '-help' : undefined} {...props} />
    {help && <p id={id + '-help'} className="text-xs text-muted-foreground">{help}</p>}</div>;
}

export function LongField({ label, help, ...props }: ComponentProps<'textarea'> & { label: string; help?: ReactNode }) {
  const id = useId();
  return <div className="grid min-w-0 gap-2 text-sm"><label className="font-medium" htmlFor={id}>{label}</label>
    <textarea id={id} rows={4} aria-describedby={help ? id + '-help' : undefined} className="desk-long" {...props} />
    {help && <p id={id + '-help'} className="text-xs text-muted-foreground">{help}</p>}</div>;
}

/** A filter above a list. Its first option stands for everything. */
export function Filter({ label, options, value, onChange }: { label: string; options: readonly Option[]; value: string; onChange: (value: string) => void }) {
  return <Select value={value || 'none'} onValueChange={next => onChange(next === 'none' ? '' : next)}>
    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent position="popper">{options.map(([key, text]) => <SelectItem key={key} value={key || 'none'}>{text}</SelectItem>)}</SelectContent>
  </Select>;
}

export function ListSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <div data-list-search="" role="search"><Search aria-hidden="true" />
    <Input type="search" aria-label={label} placeholder={label} maxLength={200} value={value} onChange={event => onChange(event.target.value)} /></div>;
}

const done = ['resolved', 'completed', 'published', 'approved', 'fulfilled'];
const bad = ['rejected', 'failed', 'rolled_back'];
export function Status({ value }: { value: string }) {
  return <span data-desk-status={done.includes(value) ? 'done' : bad.includes(value) ? 'bad' : ''}>{sentenceLabel(value)}</span>;
}

export function Person({ id, name }: { id?: string | null; name?: string }) {
  if (!id) return <span className="text-muted-foreground">—</span>;
  return <span className="flex min-w-0 items-center gap-2"><InitialsAvatar id={id} name={name ?? 'Unknown user'} size="tiny" /><span className="truncate">{name ?? 'Unknown user'}</span></span>;
}

export const day = (value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const moment = (value: string) => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export type Column<T> = { head: ReactNode; cell: (row: T) => ReactNode; /** Hidden below this width. */ from?: 'sm' | 'lg' };
const width = { sm: 'hidden sm:table-cell', lg: 'hidden lg:table-cell' };

/** A list of records. The whole row opens one: a page through `href`, or a drawer through `open`. */
export function Records<T extends { id: string }>({ label, rows, columns, href, open, pick, empty }: {
  label: string; rows: readonly T[]; columns: Column<T>[]; href?: (row: T) => string; open?: (row: T) => void
  pick?: { chosen: string[]; toggle: (id: string, on: boolean) => void; label: (row: T) => string }; empty: ReactNode
}) {
  return <div data-table-frame="" role="region" aria-label={label} className="min-w-0 overflow-auto">
    {rows.length > 0 && <Table aria-label={label}>
      <TableHeader><TableRow>{pick && <TableHead className="w-10"><span className="sr-only">Select</span></TableHead>}
        {columns.map((column, index) => <TableHead key={index} className={column.from && width[column.from]}>{column.head}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.id} data-record-row={open || href ? '' : undefined} className={open ? 'cursor-pointer' : undefined}
        onClick={open && (event => { event.currentTarget.querySelector<HTMLButtonElement>('button[data-opens]')?.focus(); open(row); })}>
        {pick && <TableCell className="w-10"><label className="rowSelect"><input type="checkbox" aria-label={pick.label(row)} checked={pick.chosen.includes(row.id)}
          onChange={event => pick.toggle(row.id, event.target.checked)} /></label></TableCell>}
        {columns.map((column, index) => <TableCell key={index} className={column.from && width[column.from]}>
          {index > 0 ? column.cell(row) : href ? <Link prefetch={false} className="desk-row" href={href(row)}>{column.cell(row)}</Link>
            : open ? <button type="button" data-opens="" data-slot="member-trigger" aria-haspopup="dialog" className="desk-row">{column.cell(row)}</button> : <div className="desk-row">{column.cell(row)}</div>}
        </TableCell>)}
      </TableRow>)}</TableBody>
    </Table>}
    {!rows.length && <div role="status" className="grid gap-1 p-8 text-center text-sm text-muted-foreground">{empty}</div>}
  </div>;
}

export const count = (total: number, one: string, many = one + 's') => `${total} ${total === 1 ? one : many}`;

export function MoreMenu({ label = 'More actions', items }: { label?: string; items: { label: string; run?: () => void; href?: string }[] }) {
  const row = 'flex cursor-default items-center rounded-sm px-2 py-1.5 text-sm text-foreground no-underline outline-none focus:bg-accent';
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger asChild><Button type="button" variant="outline" size="icon" aria-label={label}><Ellipsis strokeWidth={3} /></Button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={4} data-motion="popup" className="z-50 min-w-40 rounded-md border border-solid border-border bg-popover p-1 text-popover-foreground shadow-md">
      {items.map(item => item.href
        ? <DropdownMenu.Item key={item.label} asChild><a data-slot="button" className={row} href={item.href}>{item.label}</a></DropdownMenu.Item>
        : <DropdownMenu.Item key={item.label} className={row} onSelect={item.run}>{item.label}</DropdownMenu.Item>)}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

/** A form over the page: a small window for up to three fields (`small`), otherwise a drawer.
 *  `onSubmit` answers true when it was saved; the form then closes. Otherwise it stays, with what was typed. */
export function FormPanel({ open, close, title, description, submit, busy, error, small, kept, canSubmit = true, onSubmit, children }: {
  open: boolean; close: () => void; title: string; description?: ReactNode; submit: string; busy: boolean; error?: string; small?: boolean
  /** The app keeps the typed text by itself, so closing needs no question. */
  kept?: boolean; canSubmit?: boolean; onSubmit: (fields: FormData) => Promise<boolean>; children: ReactNode
}) {
  const id = useId();
  const [dirty, setDirty] = useState(false);
  if (!open && dirty) setDirty(false);
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && await onSubmit(new FormData(event.currentTarget))) close();
  };
  const fields = <Changed.Provider value={() => setDirty(true)}>{children}{error && <p role="alert" className="desk-error">{error}</p>}</Changed.Provider>;
  if (small) return <Dialog open={open} onOpenChange={next => { if (!next && !busy) close(); }}>
    <DialogContent className={modalClass} {...(description ? {} : { 'aria-describedby': undefined })}>
      <ModalHead title={title} description={description} />
      <form method="post" className={drawerForm} onSubmit={send}><DrawerBody>{fields}</DrawerBody>
        <DrawerFooter><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></DialogClose>
          <Button type="submit" disabled={busy || !canSubmit}>{submit}</Button></DrawerFooter></form>
    </DialogContent>
  </Dialog>;
  return <RecordDrawer open={open} close={close} title={title} saving={busy} unsaved={dirty && !kept} footer={<>
    <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" form={id} disabled={busy || !canSubmit}>{submit}</Button></>}>
    <form id={id} method="post" className="grid gap-5" onSubmit={send} onChange={() => setDirty(true)}>{description && <p className="text-sm text-muted-foreground">{description}</p>}{fields}</form>
  </RecordDrawer>;
}

/** Name and value pairs at the top of an open record. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="desk-facts">{items.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

export function Notice({ children }: { children?: ReactNode }) {
  return children ? <p role="status" className="desk-notice">{children}</p> : null;
}
