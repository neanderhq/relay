import type { ReactNode } from "react"
export function PageHeader({ title, status, metadata, children }: { title: string; status?: ReactNode; metadata?: ReactNode; children?: ReactNode }) {
  return (
    <div data-page-heading="">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="min-w-0">{title}</h1>
          {status && <span className="inline-flex shrink-0 whitespace-nowrap">{status}</span>}
        </div>
        {metadata && <p>{metadata}</p>}
      </div>
      {children && <div data-heading-actions="">{children}</div>}
    </div>
  )
}
