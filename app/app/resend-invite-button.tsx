"use client"

import { useActionState } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { appCopy } from "@/lib/copy"
import { resendInviteAction, type StartProjectState } from "./actions"

const initialState: StartProjectState = { status: "idle" }

export function ResendInviteButton() {
  const [state, formAction, isPending] = useActionState(resendInviteAction, initialState)

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <Button type="submit" disabled={isPending} aria-disabled={isPending} className="self-start">
        {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
        {isPending ? appCopy.resendingButton : appCopy.resendButton}
      </Button>
      {state.status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {appCopy.resendError}
        </p>
      ) : null}
    </form>
  )
}
