"use client"

import { useActionState, useEffect, useState } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { AI_SHARE_CODES, MAX_ANSWER_LENGTH } from "@/lib/retro/feedback"
import { retroFeedbackAction, type RetroActionState } from "@/app/app/retro/actions"

const { retro } = dashboardCopy

const fieldClass =
  "w-full rounded-sm border border-border-control bg-surface-raised px-3 py-2 text-body-sm text-ink placeholder:text-ink-subtle"

const initialState: RetroActionState = { status: "idle" }

function TextQuestion({ name, label }: { name: string; label: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-body-sm text-ink">{label}</span>
      <textarea name={name} rows={3} maxLength={MAX_ANSWER_LENGTH} className={fieldClass} />
    </label>
  )
}

/**
 * Optional feedback. Skip saves an empty mark, Send needs at least one answer (checked here for the button and again on the server).
 * After a successful save the page re-renders without the form (revalidatePath in the action).
 */
type Props = { sprintRunId: string; onSubmitted?: () => void; onFailed?: () => void }

export function FeedbackForm({ sprintRunId, onSubmitted, onFailed }: Props) {
  const [state, formAction, isPending] = useActionState(retroFeedbackAction, initialState)
  const [filled, setFilled] = useState(false)
  useEffect(() => {
    if (state.status === "error") onFailed?.()
  }, [state, onFailed])

  return (
    <form
      action={formAction}
      onSubmit={() => onSubmitted?.()}
      onChange={(event) => {
        const data = new FormData(event.currentTarget)
        setFilled(["useful", "stuck", "learned"].some((n) => String(data.get(n) ?? "").trim() !== "") || data.get("aiShare") !== null)
      }}
      className="flex max-w-prose flex-col gap-4"
    >
      <input type="hidden" name="sprintRunId" value={sprintRunId} />
      <TextQuestion name="useful" label={retro.questions.useful} />
      <TextQuestion name="stuck" label={retro.questions.stuck} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-body-sm text-ink">{retro.questions.ai}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {AI_SHARE_CODES.map((code, index) => (
            <label key={code} className="flex min-h-8 items-center gap-2 text-body-sm text-ink">
              <input type="radio" name="aiShare" value={code} className="size-4 accent-primary" />
              {retro.aiShare[index]}
            </label>
          ))}
        </div>
      </fieldset>
      <TextQuestion name="learned" label={retro.questions.learned} />
      <div className="flex gap-2">
        <Button type="submit" name="intent" value="skip" variant="ghost" disabled={isPending}>
          {retro.skip}
        </Button>
        <Button type="submit" name="intent" value="send" variant="secondary" disabled={isPending || !filled}>
          {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
          {retro.send}
        </Button>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {retro.error}
        </p>
      ) : null}
    </form>
  )
}
