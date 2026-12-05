"use client"

import { useActionState, type ReactNode } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { retryDeletionAction, type RetryDeletionState } from "./actions"

const initialState: RetryDeletionState = { status: "idle" }

/**
 * "Try again" with the error line. `children` (the Sign out form) sits in the same row as the button; the error is its own line below,
 * so the buttons keep their place whether or not an error shows.
 */
export function RetryDeletionActions({ children }: { children?: ReactNode }) {
  const [state, formAction, isPending] = useActionState(retryDeletionAction, initialState)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <form action={formAction}>
          <Button type="submit" disabled={isPending} aria-disabled={isPending}>
            {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
            {dashboardCopy.deleting.tryAgain}
          </Button>
        </form>
        {children}
      </div>
      {state.status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {dashboardCopy.settings.deleteError}
        </p>
      ) : null}
    </div>
  )
}
