import { useRef } from "react"

type FocusEvents = { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }

/** Radix gives the keyboard back only to a fixed trigger. A window opened from code, a table row or a menu returns it here, to where it was opened. */
export function useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus }: FocusEvents): FocusEvents {
  const opener = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: event => {
      const active = document.activeElement
      // A menu is gone by the time the window closes; its button is still there.
      const menu = active?.closest("[role=menu]")?.getAttribute("aria-labelledby")
      const from = menu ? document.getElementById(menu) : active
      opener.current = from instanceof HTMLElement && from !== document.body ? from : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus: event => {
      onCloseAutoFocus?.(event)
      if (event.defaultPrevented || !opener.current?.isConnected) return
      event.preventDefault()
      opener.current.focus()
    },
  }
}
