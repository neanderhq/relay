'use client';
import { useEffect, useState } from 'react';
export default function ChangesPage() { const [rows, setRows] = useState<any[]>([]); useEffect(() => { fetch('/api/me').then((r) => r.json()).then((me) => fetch(`/api/changes?companyId=${me.user.companyId}`)).then((r) => r.json()).then((data) => setRows(data.changes ?? [])); }, []); return <main><h1>Changes</h1><p>Plan standard, normal, and emergency changes with approval states and rollback plans.</p><ul>{rows.map((row) => <li key={row.id}><strong>{row.number}</strong> — {row.title} · {row.type} · {row.status}</li>)}</ul></main>; }
