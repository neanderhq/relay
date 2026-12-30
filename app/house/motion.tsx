"use client"

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown, LoaderCircle } from "./glyphs"
import { Button } from "../../components/ui/button"

// The app opens, then a page loads: the second logo goes on with the beat of the first and does not fade in again.
let beat: { since: CSSNumberish; seen: number } | null = null
function keepBeat(node: HTMLElement | null) {
  if (!node) { if (beat) beat.seen = performance.now(); return }
  const moving = node.getAnimations({ subtree: true })
  if (beat && performance.now() - beat.seen < 400) {
    for (const animation of moving) animation.startTime = beat.since
    node.closest("[data-app-loader], [data-page-loader]")?.getAnimations().forEach(animation => animation.finish())
  } else {
    beat = null
    moving[0]?.ready.then(({ startTime }) => { if (startTime !== null) beat = { since: startTime, seen: performance.now() } }, () => {})
  }
}

/** The logo with a quiet heartbeat. For an app that opens, or a whole page that loads. Use the compact product mark. */
export function LogoLoader({ mark, label, size = "default" }: { mark: ReactNode; label: string; size?: "default" | "small" }) {
  return (
    <span role="status">
      <span ref={keepBeat} data-heart="" data-size={size} aria-hidden="true">
        <span data-heart-ring="" /><span data-heart-ring="" />
        <span data-heart-logo="" data-brand-mark="">{mark}</span>
      </span>
      <span className="sr-only">{label}</span>
    </span>
  )
}
/** True once a wait is long enough to need the logo. It is true only while `pending` is: a timer that ends in the moment the
 *  page arrives must never bring the logo back. Derive `pending` from what is really still loading, not from the click. */
export function useSlow(pending: boolean) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setSlow(true), 140)
    return () => { clearTimeout(timer); setSlow(false) }
  }, [pending])
  return pending && slow
}
// Nothing is known yet: the middle of the screen.
export function AppLoader(props: { mark: ReactNode; label: string }) {
  return <div data-app-loader=""><LogoLoader {...props} /></div>
}
// A page, a long list or a whole record loads: the middle of the content. The sidebar, header and title stay.
export function PageLoader(props: { mark: ReactNode; label: string; size?: "default" | "small" }) {
  return <div data-page-loader=""><LogoLoader {...props} /></div>
}

// Both labels contribute to layout so the action keeps the same width.
export function PendingLabel({ busy, label, pending }: { busy: boolean; label: string; pending: string }) {
  return (
    <span className="grid place-items-center">
      <span className={busy ? "invisible col-start-1 row-start-1" : "col-start-1 row-start-1"}>{label}</span>
      <span className={`col-start-1 row-start-1 flex items-center gap-2 ${busy ? "" : "invisible"}`}>
        {busy && <LoaderCircle data-loader="spin" aria-hidden="true" className="size-4" />}
        {pending}
      </span>
    </span>
  )
}

// For custom inline disclosures. Prefer equivalent built-in primitives when available.
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div>
      <Button type="button" variant="ghost" className="w-full justify-between max-md:min-h-11"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {title}
        <ChevronDown data-disclosure-icon="" aria-hidden="true" className="size-4" />
      </Button>
      <div id={id} data-disclosure={open ? "open" : "closed"} inert={!open}>
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </div>
  )
}

// One card or one part of a page that is already there. Never a whole page.
export function PartSkeleton({ label, children }: { label: string; children: ReactNode }) {
  return <div role="status" data-part-loader="">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">{children}</div>
  </div>
}
export function Shimmer({ className }: { className: string }) {
  return <div aria-hidden="true" data-loader="shimmer" className={className} />
}

// Put PageEnter inside the persistent shell, around the content only. `page` names the
// destination or record. Leave drawers, tabs, filters and searches out of it.
export function PageEnter({ page, children }: { page: string; children: ReactNode }) {
  return <div key={page} data-page-enter="">{children}</div>
}
// Tab content slides from the side it sits on. `order` is the tab's position. Keep one PanelEnter
// mounted across the tabs, inside one panel whose value is the open tab, as detail.tsx does. One per
// panel starts fresh on every switch and never moves. Never put it on the panel element itself: some
// libraries cancel animation there.
export function PanelEnter({ order, children }: { order: number; children: ReactNode }) {
  const [seen, setSeen] = useState({ order, from: "" })
  if (seen.order !== order) setSeen({ order, from: order < seen.order ? "back" : "forward" })
  // No motion on first show: the page or drawer is already moving.
  return <div key={order} data-panel-enter={seen.from || undefined}>{children}</div>
}
// The highlight that glides between destinations or tabs. Make it the first child of an
// element with data-slide-track and give it the selected item's own surface classes.
export function SlideMark({ className }: { className: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const mark = ref.current!, track = mark.parentElement!
    const place = () => {
      const on = [...track.querySelectorAll<HTMLElement>("[aria-current]:not([aria-current=false]),[aria-selected=true],[aria-pressed=true],[data-active=true]")].find(e => e.offsetWidth)
      mark.hidden = !on
      if (!on) return
      const a = on.getBoundingClientRect(), b = track.getBoundingClientRect()
      // A window that opens is still scaled. Measured against the track's own width, the mark fits once it has grown.
      const scale = b.width / parseFloat(getComputedStyle(track).width) || 1
      Object.assign(mark.style, { width: a.width / scale + "px", height: a.height / scale + "px",
        transform: `translate(${(a.left - b.left) / scale - track.clientLeft + track.scrollLeft}px, ${(a.top - b.top) / scale - track.clientTop + track.scrollTop}px)` })
    }
    place()
    // The first placement does not glide in from the corner.
    const frame = requestAnimationFrame(() => { track.dataset.slideReady = "" })
    // While the container resizes, the mark follows its item exactly. A glide already under way continues.
    const follow = () => {
      if (mark.getAnimations().length) return place()
      mark.style.transition = "none"
      place()
      void mark.offsetWidth
      mark.style.transition = ""
    }
    const changes = new MutationObserver(place), size = new ResizeObserver(follow)
    changes.observe(track, { subtree: true, childList: true, attributeFilter: ["aria-current", "aria-selected", "aria-pressed", "data-active"] })
    size.observe(track)
    // A font that arrives late widens the items while the track keeps its size.
    document.fonts?.addEventListener("loadingdone", follow)
    return () => { cancelAnimationFrame(frame); document.fonts?.removeEventListener("loadingdone", follow); changes.disconnect(); size.disconnect(); delete track.dataset.slideReady }
  }, [])
  return <span ref={ref} hidden aria-hidden="true" data-slide-mark="" className={className} />
}
