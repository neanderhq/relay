"use client"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

type Seen = { target: HTMLElement; text: string; keys?: string; side: string; first?: boolean }
// A checkbox or switch is no icon button. Its label stands beside it.
const press = ":is(button, a[href], [role=button]):not([role=checkbox], [role=switch])"
// Letters count as words. A number on a bell, the letter of a logo or text for screen readers alone does not.
const wordless = (e: Element) => {
  const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const box = text.parentElement!.getBoundingClientRect()
    if (/\p{L}/u.test(text.textContent!) && box.width > 1 && box.height > 1 && !text.parentElement!.closest("svg, kbd, [aria-hidden=true]")) return false
  }
  return true
}
const read = (target: HTMLElement): Seen | null => {
  const own = target.dataset.hint
  // An open menu says enough. data-hint="" switches the hint off.
  if (own === "" || target.closest('[data-slot="tooltip-trigger"]') || target.matches('[aria-haspopup][aria-expanded="true"]')) return null
  if (own === undefined && !(target.querySelector("svg") && wordless(target))) return null
  const text = own ?? (target.getAttribute("aria-label") || target.textContent!.trim())
  return text ? { target, text, keys: target.dataset.hintKeys, side: target.closest<HTMLElement>("[data-hint-side]")?.dataset.hintSide ?? "bottom" } : null
}

/**
 * The one tooltip of the app. Render it once in the root layout: every button that shows only an icon says its name.
 * A button can shorten it (`data-hint="More"`), add a shortcut (`data-hint-keys="⌘B"`) or choose its side (`data-hint-side="right"`).
 * A button that covers a whole card marks its icon with `data-hint-at`, so that the name stands there.
 */
export function IconHints() {
  const [seen, setSeen] = useState<Seen | null>(null), box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let over: HTMLElement | null = null, timer = 0, left = 0, key = "", shown = false
    const stop = new AbortController(), on = { capture: true, passive: true, signal: stop.signal }
    const hide = () => { clearTimeout(timer); if (shown) left = performance.now(); shown = false; setSeen(null) }
    const show = (target: HTMLElement, first: boolean) => { if (target !== over || !target.isConnected) return; const next = read(target); shown = Boolean(next); setSeen(next && { ...next, first }) }
    const at = (event: Event) => event.target instanceof Element ? event.target.closest<HTMLElement>(press) : null
    document.addEventListener("pointerover", event => {
      const target = event.pointerType === "touch" ? null : at(event)
      if (target === over) return
      hide(); over = target
      // The first one waits a moment. Moving on to the next icon shows it at once.
      const first = performance.now() - left > 300
      if (target) timer = window.setTimeout(show, first ? 150 : 0, target, first)
    }, on)
    document.documentElement.addEventListener("pointerleave", () => { hide(); over = null }, { signal: stop.signal })
    // Only moving with the keyboard shows it. Focus that comes back from a closed menu or window does not.
    document.addEventListener("focusin", event => { const target = at(event); if (!target || !/^(Tab|Arrow|Home|End)/.test(key)) return; hide(); over = target; show(target, true) }, on)
    document.addEventListener("focusout", event => { if (over && over === event.target) { hide(); over = null } }, on)
    // The timer of a pressed button must not end over the menu it opened.
    document.addEventListener("keydown", event => { key = event.key; hide() }, on)
    for (const type of ["pointerdown", "scroll", "wheel", "dragstart"]) document.addEventListener(type, event => { if (type === "pointerdown") key = ""; hide() }, on)
    return () => { stop.abort(); clearTimeout(timer) }
  }, [])

  // The name follows the state of its button, and nothing stays behind when the button goes.
  const target = seen?.target
  useEffect(() => {
    if (!target) return
    const look = new MutationObserver(() => setSeen(now => {
      if (!now || !target.isConnected) return null
      const next = read(target)
      return next?.text === now.text ? now : next
    }))
    look.observe(document.body, { subtree: true, childList: true, attributeFilter: ["aria-label", "data-hint", "aria-expanded"] })
    return () => look.disconnect()
  }, [target])

  useLayoutEffect(() => {
    const hint = box.current
    if (!seen || !hint) return
    const a = (seen.target.querySelector("[data-hint-at]") ?? seen.target).getBoundingClientRect(), width = hint.offsetWidth, height = hint.offsetHeight, gap = 6, edge = 8
    let x = a.left + (a.width - width) / 2, y = a.bottom + gap
    if (seen.side === "right") { x = a.right + 12; y = a.top + (a.height - height) / 2 }
    else if (a.top - gap - height >= edge && (seen.side === "top" || y + height > innerHeight - edge)) y = a.top - gap - height
    hint.style.translate = `${Math.round(Math.max(edge, Math.min(x, innerWidth - width - edge)))}px ${Math.round(Math.max(edge, Math.min(y, innerHeight - height - edge)))}px`
  }, [seen])

  // It repeats the name of the button, so a screen reader hears it once.
  return seen && <div ref={box} data-side-hint="" data-icon-hint="" data-state={seen.first ? "delayed-open" : "instant-open"} aria-hidden="true">{seen.text}{seen.keys && <kbd>{seen.keys}</kbd>}</div>
}
