import { PageTitle } from "@/components/dashboard/shared/page-title"
import { dashboardCopy } from "@/lib/copy"
import type { RetroPageData } from "@/lib/retro/load"
import { RetroSummary } from "./retro-summary"

/** Retro of the sprint: a short note until every ticket is merged, then the summary, the feedback form and the next-sprint button. */
export function RetroScreen({ data }: { data: RetroPageData }) {
  return (
    <div className="flex max-w-ticket flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.retro}</PageTitle>
      {data.finished ? (
        <RetroSummary data={data.view} sprintRunId={data.sprintRunId} remarks={data.remarks} workOnNext={data.workOnNext} feedback={data.feedback} action={data.action} />
      ) : (
        <p className="max-w-prose text-body text-ink-muted">{dashboardCopy.retro.notFinished}</p>
      )}
    </div>
  )
}
