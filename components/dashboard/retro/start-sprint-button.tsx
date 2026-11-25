"use client"

import { useActionState } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { startNextSprintAction, type RetroActionState } from "@/app/app/retro/actions"

const initialState: RetroActionState = { status: "idle" }

/** "Start Sprint 2": the action redirects to Home on success; an error stays on the page. */
export function StartSprintButton() {
  const [state, formAction, isPending] = useActionState(startNextSprintAction, initialState)
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <Button type="submit" disabled={isPending} aria-disabled={isPending} className="self-start">
        {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
        {dashboardCopy.retro.startSprint2}
      </Button>
      {state.status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {dashboardCopy.retro.error}
        </p>
      ) : null}
    </form>
  )
}
