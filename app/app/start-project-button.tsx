"use client"

import { useActionState } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { appCopy } from "@/lib/copy"
import { startProjectAction, type StartProjectState } from "./actions"

const initialState: StartProjectState = { status: "idle" }

export function StartProjectButton() {
  const [state, formAction, isPending] = useActionState(startProjectAction, initialState)

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <Button type="submit" disabled={isPending} aria-disabled={isPending} className="self-start">
        {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
        {isPending ? appCopy.startingButton : appCopy.startButton}
      </Button>
      {state.status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {appCopy.startError}
        </p>
      ) : null}
    </form>
  )
}
