import { Lightbulb } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import { InlineText } from "@/components/dashboard/shared/inline-text"

export function AiTip({ text, repoUrl }: { text: string; repoUrl: string | null }) {
  return (
    <section aria-labelledby="ai-tip-title" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
      <h2 id="ai-tip-title" className="flex items-center gap-2 text-caption text-ink-muted">
        <Lightbulb aria-hidden="true" strokeWidth={1.5} className="size-4" />
        {dashboardCopy.ticket.aiTip}
      </h2>
      <p className="text-body-sm text-ink"><InlineText text={text} repoUrl={repoUrl} /></p>
    </section>
  )
}
