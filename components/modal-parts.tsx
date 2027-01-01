// Email Campaigns app/parts.tsx, modal branch. App-specific forms own submission.
import type { ReactNode } from "react"
import { DialogTitle, DialogDescription } from "./ui/dialog"

export const modalClass = "flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[480px]"
export function ModalHead({title,description}:{title:ReactNode;description?:ReactNode}) {
  return (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-6 py-4 pr-14">
          <div className="min-w-0 flex-1 basis-40">
            <DialogTitle tabIndex={-1} data-sheet-title="" className="leading-6 outline-none wrap-anywhere">{title}</DialogTitle>
            {description && <DialogDescription className="mt-1">{description}</DialogDescription>}
          </div>
        </div>
  )
}
export const drawerForm = "flex min-h-0 flex-1 flex-col";
export function DrawerBody({ children }: { children: ReactNode }) {
  return <div data-modal-body="" className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>;
}
export function DrawerFooter({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-6 py-3">{children}</div>;
}
