'use client';
import { sentenceLabel } from '../lib/labels.ts';
import { count, day, Records } from './desk';

type Row = { id: string; subject: string; type: string; priority: string; createdAt: string };
export function OpenTickets({ rows }: { rows: Row[] }) {
  return <Records label="Open tickets" rows={rows} href={row => `/tickets/${row.id}`} empty="No open tickets." columns={[
    { head: count(rows.length, 'ticket'), cell: row => <><span>{row.subject}</span><small>{sentenceLabel(row.type)}</small></> },
    { head: 'Priority', cell: row => row.priority.toUpperCase() },
    { head: 'Created', from: 'sm', cell: row => day(row.createdAt) },
  ]} />;
}
