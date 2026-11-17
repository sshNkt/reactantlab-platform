"use client"

import { MessageSquare, X } from "lucide-react"
import { useRef, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"

/** Below lg: a corner button opens the chat as a full-screen modal <dialog> (focus trap and Esc are native). */
export function AskKaiDialog({ children }: { children: ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  return (
    <div className="lg:hidden">
      <Button
        className="fixed right-4 bottom-4 z-10 h-10 shadow-popover"
        aria-haspopup="dialog"
        onClick={() => dialogRef.current?.showModal()}
      >
        <MessageSquare aria-hidden="true" strokeWidth={1.5} />
        {dashboardCopy.ticket.askKai}
      </Button>
      <dialog
        ref={dialogRef}
        aria-label={dashboardCopy.ticket.askKai}
        className="m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto bg-bg p-0 text-ink backdrop:bg-bg"
      >
        <div className="flex flex-col gap-4 p-4">
          <Button
            variant="ghost"
            size="icon"
            className="size-10 self-end"
            aria-label={dashboardCopy.ticket.close}
            title={dashboardCopy.ticket.close}
            onClick={() => dialogRef.current?.close()}
          >
            <X aria-hidden="true" strokeWidth={1.5} />
          </Button>
          {children}
        </div>
      </dialog>
    </div>
  )
}
