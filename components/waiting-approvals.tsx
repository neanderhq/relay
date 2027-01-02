'use client';
import { count, day, Records } from './desk';

export type WaitingApproval = { id: string; title: string; from: string; href: string; createdAt: string };
export function WaitingApprovals({ rows }: { rows: WaitingApproval[] }) {
  return <Records label="Waiting for your approval" rows={rows} href={row => row.href} empty="Nothing is waiting for you." columns={[
    { head: count(rows.length, 'approval'), cell: row => <><span>{row.title}</span><small>{row.from}</small></> },
    { head: 'Requested', from: 'sm', cell: row => day(row.createdAt) },
  ]} />;
}
