'use client';
import { useEffect, useState } from 'react';
export default function ProblemsPage() { const [rows, setRows] = useState<any[]>([]); useEffect(() => { fetch('/api/me').then((r) => r.json()).then((me) => fetch(`/api/problems?companyId=${me.user.companyId}`)).then((r) => r.json()).then((data) => setRows(data.problems ?? [])); }, []); return <main><h1>Problems</h1><p>Connect recurring incidents to root cause, workaround, known error, and resolution records.</p><ul>{rows.map((row) => <li key={row.id}><strong>{row.number}</strong> — {row.title} · {row.status}</li>)}</ul></main>; }
