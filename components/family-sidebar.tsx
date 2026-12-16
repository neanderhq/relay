"use client";

import { useState, type ReactNode } from "react";
import { ProductMark } from "./product-mark";
import { Dialog } from "radix-ui";

export function Glyph({ path }: { path: string }) {
  return <svg width="16" height="16" aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

export function Sidebar({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const [compact, setCompact] = useState(false);
  const label = compact ? "Expand navigation" : "Collapse navigation";
  return (
    <aside className="family-sidebar" data-ui="sidebar" data-compact={compact}>
      <div className="family-brand">
        {!compact && brand}
        <button type="button" data-ui="rail-toggle" aria-label={label} title={label}
          aria-expanded={!compact} onClick={() => setCompact(!compact)}>
          {compact ? <span data-ui="brand-mark" aria-hidden="true">
            <ProductMark /><Glyph path="M3 4h18v16H3zM9 4v16m4-11 3 3-3 3" />
          </span> : <Glyph path="M3 4h18v16H3zM9 4v16m7-11-3 3 3 3" />}
        </button>
      </div>
      {children}
    </aside>
  );
}



export function Drawer({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="family-mobile" aria-label="Open navigation"><Glyph path="M3 6h18M3 12h18M3 18h18" /></Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="family-overlay" />
        <Dialog.Content className="family-sidebar family-drawer" aria-describedby={undefined}>
          <Dialog.Title asChild><div className="family-brand">{brand}
            <Dialog.Close aria-label="Close navigation"><Glyph path="M6 6l12 12M6 18 18 6" /></Dialog.Close>
          </div></Dialog.Title>
          <div onClick={event => {
            if (event.target instanceof Element && event.target.closest("a,button")) setOpen(false);
          }}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
