import { PageTitle } from "@/components/dashboard/shared/page-title"
import { dashboardCopy } from "@/lib/copy"

/** Retro of the sprint. Finished sprint: a short note until retros are real (RL-13). */
export function RetroScreen({ finished }: { finished: boolean }) {
  return (
    <div className="flex max-w-prose flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.retro}</PageTitle>
      <p className="text-body text-ink-muted">{finished ? dashboardCopy.retro.sprintComplete : dashboardCopy.retro.notFinished}</p>
    </div>
  )
}
