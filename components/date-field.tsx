"use client";

import { useId, useRef, useState } from "react";
import { CalendarDays } from "../app/house/glyphs";
import { Button } from "./ui/button";
import { Calendar } from "./ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/** A calendar day such as 2027-01-15, written the way the app writes its other dates. */
export const formatDay = (day: string) => new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const today = () => { const now = new Date(); return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())); };
/** Changes the form's field the way typing does, so the form hears about it. */
function setField(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** A calendar day as YYYY-MM-DD. With `name` it is sent with its form. `bare` leaves the label to screen readers. */
export function DateField({ label, name, value, initial = "", required, disabled, bare, onChange }: {
  label: string; name?: string; value?: string; initial?: string; required?: boolean; disabled?: boolean; bare?: boolean; onChange?: (day: string) => void;
}) {
  const id = useId(), input = useRef<HTMLInputElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const [own, setOwn] = useState(initial), [open, setOpen] = useState(false), [missing, setMissing] = useState(false);
  const current = value ?? own, day = current.slice(0, 10), selected = day ? new Date(day + "T00:00:00Z") : undefined;
  function pick(next: string) { if (input.current) setField(input.current, next); setMissing(false); }
  return <div className="grid min-w-0 gap-2 text-sm"><span id={id} className={bare ? "sr-only" : "font-medium"}>{label}</span>
    <div className="relative flex min-w-0 gap-2">
      <input ref={input} type="text" name={name} value={current} required={required} disabled={disabled} tabIndex={-1} aria-hidden="true" data-date-value="" className="sr-only"
        onChange={event => { setOwn(event.target.value); onChange?.(event.target.value); }}
        onInvalid={event => { event.preventDefault(); setMissing(true); if (event.currentTarget.form?.querySelector(":invalid") === event.currentTarget) trigger.current?.focus(); }} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><button ref={trigger} type="button" data-slot="select-trigger" data-date-field="" disabled={disabled} aria-labelledby={`${id} ${id}-day`} aria-invalid={missing || undefined} aria-describedby={missing ? `${id}-missing` : undefined}
          className="flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm font-normal outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-md:h-11 max-md:text-base">
          <span id={`${id}-day`} className={day ? "truncate" : "truncate text-muted-foreground"}>{day ? formatDay(day) : "Choose a date"}</span><CalendarDays aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /></button></PopoverTrigger>
        <PopoverContent align="start" collisionPadding={12} aria-label={label} className="max-h-(--radix-popover-content-available-height) w-auto overflow-auto p-0"
          onOpenAutoFocus={event => {
            // Start on the chosen day, or on the day the calendar offers.
            const calendar = event.currentTarget as HTMLElement;
            const target = calendar.querySelector<HTMLElement>('[aria-selected=true] button:not(:disabled)') ?? calendar.querySelector<HTMLElement>('td button[tabindex="0"]:not(:disabled)');
            if (target) { event.preventDefault(); target.focus(); }
          }}>
          <Calendar mode="single" required timeZone="UTC" today={today()} defaultMonth={selected ?? today()} selected={selected}
            onSelect={date => { pick(date.toISOString().slice(0, 10)); setOpen(false); }} />
          {day && !required && <div className="border-t p-2"><Button type="button" variant="ghost" size="sm" className="w-full" onClick={() => { pick(""); setOpen(false); }}>Clear date</Button></div>}
        </PopoverContent>
      </Popover>
    </div>
    {missing && <p id={`${id}-missing`} role="alert" className="text-sm text-destructive">Choose a date.</p>}
  </div>;
}
