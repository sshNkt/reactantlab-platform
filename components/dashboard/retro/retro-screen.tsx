import { PageTitle } from "@/components/dashboard/shared/page-title"
import { dashboardCopy } from "@/lib/copy"

/** Retro of the sprint. Finished sprint: only the title until retros are real (RL-13). */
export function RetroScreen({ finished }: { finished: boolean }) {
  return (
    <div className="flex max-w-prose flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.retro}</PageTitle>
      {finished ? null : <p className="text-body text-ink-muted">{dashboardCopy.retro.notFinished}</p>}
    </div>
  )
}
