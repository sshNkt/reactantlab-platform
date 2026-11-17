"use client"

import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"

const { retro } = dashboardCopy

const fieldClass =
  "w-full rounded-sm border border-border-control bg-surface-raised px-3 py-2 text-body-sm text-ink placeholder:text-ink-subtle"

function TextQuestion({ name, label }: { name: string; label: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-body-sm text-ink">{label}</span>
      <textarea name={name} rows={3} className={fieldClass} />
    </label>
  )
}

/** Optional feedback. Nothing is sent yet: submit is intercepted. */
export function FeedbackForm() {
  return (
    <form onSubmit={(event) => event.preventDefault()} className="flex flex-col gap-4">
      <TextQuestion name="useful" label={retro.questions.useful} />
      <TextQuestion name="stuck" label={retro.questions.stuck} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-body-sm text-ink">{retro.questions.ai}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {retro.aiShare.map((option) => (
            <label key={option} className="flex min-h-8 items-center gap-2 text-body-sm text-ink">
              <input type="radio" name="ai-share" value={option} className="size-4 accent-primary" />
              {option}
            </label>
          ))}
        </div>
      </fieldset>
      <TextQuestion name="learned" label={retro.questions.learned} />
      <div className="flex gap-2">
        <Button type="button" variant="ghost">
          {retro.skip}
        </Button>
        <Button type="submit" variant="secondary">{retro.send}</Button>
      </div>
    </form>
  )
}
