'use client';
import { useEffect, useState } from 'react';
import { errorMessage, Field, FormPanel, readJson } from '../../components/desk';
import { Button } from '../../components/ui/button';
import { SettingRow } from '../house/setting-row';

export function RecoveryEmail({ companyId }: { companyId: string }) {
  const url = `/api/recovery/owner?companyId=${encodeURIComponent(companyId)}`;
  const [email, setEmail] = useState<string>();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  useEffect(() => {
    void fetch(url).then(readJson).then(data => setEmail(data.ownerEmail ?? '')).catch(cause => setError(errorMessage(cause, 'Unable to load the recovery email.')));
  }, [url]);
  async function save(fields: FormData) {
    const ownerEmail = String(fields.get('ownerEmail')).trim().toLowerCase();
    setBusy(true); setError('');
    try {
      await readJson(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerEmail }) }));
      setEmail(ownerEmail); setSaved(true); return true;
    } catch (cause) { setError(errorMessage(cause, 'Unable to save the recovery email.')); return false; } finally { setBusy(false); }
  }
  return <SettingRow id="recovery" label="Administrator recovery email" help="Receives emergency links to reset an administrator’s password." error={open ? '' : error} status={saved ? 'Recovery email saved.' : ''}>
    <span className="mr-4 break-all">{email === undefined ? '' : email || 'Not set'}</span>
    <Button variant="outline" disabled={email === undefined} onClick={() => { setError(''); setSaved(false); setOpen(true); }}>Change</Button>
    <FormPanel small open={open} close={() => setOpen(false)} title="Change recovery email" description="Use an address an owner can always open." submit="Save" busy={busy} error={error} onSubmit={save}>
      <Field label="Recovery email" name="ownerEmail" type="email" autoComplete="email" required defaultValue={email} />
    </FormPanel>
  </SettingRow>;
}
