import type { ComponentType, ReactNode } from "react"
import { ChevronRight } from "./glyphs"

// The key numbers of a dashboard: two to five cards, each with its icon. Styles live in standard.css. Copy it and use the
// app's own link. Numbers people compare inside one panel, such as the results of one survey, stay in summary-numbers.tsx.

const number = new Intl.NumberFormat("en")

export type Stat = {
  label: string
  value: number
  icon: ComponentType<{ "data-widget-icon"?: string; "data-tile"?: string; "aria-hidden"?: boolean }>
  /** What the number is about. It gives the icon its color. */
  tone: "work" | "time" | "status" | "attention" | "complete"
  /** The amount behind the number, where there is one: "$4,100.00". */
  amount?: string
} & (
  /** The list behind the number. It shows as many entries as the number says. */
  | { href: string; open?: never }
  /** Or a window: its button, which covers the whole card. Give it a name and <StatArrow /> as its content. */
  | { open: ReactNode; href?: never }
)

export const StatArrow = () => <ChevronRight aria-hidden="true" />

export function StatCards({ label, items }: { label: string; items: readonly Stat[] }) {
  return (
    <div data-stats="">
      <ul aria-label={label} data-count={items.length}>
        {items.map(({ label, value, icon: Icon, tone, amount, href, open }) => {
          const card = <>
            <span data-stat-head="">{label}<Icon data-widget-icon={tone} data-tile="" aria-hidden /></span>
            <strong>{number.format(value)}{open}</strong>
            {amount && <small>{amount}</small>}
          </>
          return <li key={label}>{href ? <a href={href} data-panel="" data-stat="" data-action="card">{card}</a> : <div data-panel="" data-stat="">{card}</div>}</li>
        })}
      </ul>
    </div>
  )
}
