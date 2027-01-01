'use client';

import { useRef, useState } from 'react';
import { Choice } from './desk';
import { Button } from './ui/button';
import { PendingLabel } from '../app/house/motion';

// Roster CsvFile picker. Ticket attachments keep the original bytes and visibility.
export function TicketAttachment({ staff, busy, upload }: {
  staff: boolean;
  busy: boolean;
  upload: (data: FormData) => Promise<number | false>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState<File>();
  const [status, setStatus] = useState('');
  const [sending, setSending] = useState(false);

  function choose(files: FileList | null) {
    if (busy || !files?.length) return;
    const next = files[0];
    const error = files.length !== 1 ? 'Choose one file at a time.'
      : !next.size || next.size > 25_000_000 ? 'Choose a file between 1 byte and 25 MB.'
      : !next.name.trim() || next.name.trim().length > 255 ? 'Use a filename of 1 to 255 characters.' : '';
    setFile(error ? undefined : next);
    setStatus(error);
  }

  return <form aria-label="Attach a file" onSubmit={async event => {
    event.preventDefault();
    if (!file || busy || sending) return;
    const form = event.currentTarget;
    const payload = new FormData(form);
    payload.set('file', file);
    setSending(true);
    setStatus('');
    try {
      if (await upload(payload)) {
        form.reset();
        setFile(undefined);
        setStatus('File uploaded.');
      } else setStatus('Upload failed. Your file is still selected.');
    } finally { setSending(false); }
  }}>
    <div data-over={over || undefined}
      onDragOver={event => {event.preventDefault(); if (!busy) setOver(true);}}
      onDragLeave={() => setOver(false)}
      onDrop={event => {event.preventDefault(); setOver(false); choose(event.dataTransfer.files);}}
      className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-input px-4 py-7 text-center text-sm transition-colors data-over:border-foreground data-over:bg-accent">
      <span className="max-w-full break-all text-muted-foreground">
        {file ? file.name + ' · ' + file.size.toLocaleString() + ' bytes' : 'Drop a file here (up to 25 MB)'}
      </span>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={()=>input.current?.click()}>
          {file ? 'Change file' : 'Choose file'}
        </Button>
        {file && <Button type="button" variant="ghost" disabled={busy} onClick={()=>{
          setFile(undefined); setStatus('Selection cleared.');
        }}>Remove</Button>}
      </div>
      <input hidden ref={input} aria-label="File (up to 25 MB)" type="file" onChange={event=>{
        choose(event.target.files);
        event.target.value = '';
      }}/>
    </div>
    <div role="status" className="text-sm">{status}</div>
    {file && <div className="flex flex-wrap items-end justify-between gap-3 pt-3">
      {staff && <div className="w-40"><Choice label="Visibility" name="visibility" disabled={busy} initial="public" options={[['public', 'Public'], ['private', 'Private']]} /></div>}
      <Button disabled={busy} type="submit"><PendingLabel busy={sending} label="Upload file" pending="Uploading…"/></Button>
    </div>}
  </form>;
}
