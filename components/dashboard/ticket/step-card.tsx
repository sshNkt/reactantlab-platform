import { CommandLine } from "@/components/dashboard/shared/command-line"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { dashboardCopy } from "@/lib/copy"
import type { StepCardView } from "@/lib/dashboard/step-card"

const FRAME = "flex flex-col gap-4 rounded-lg border border-primary bg-surface p-4"

/** Card of the PR, Tests and Merge steps (RL-66), in the frame of the first-ticket guide. No live region and no focus move: `TicketLive` announces the update. */
export function StepCard({ view }: { view: Exclude<StepCardView, { kind: "hint" }> }) {
  if (view.kind === "framed-hint") {
    return (
      <section aria-label={dashboardCopy.ticket.steps[view.stepKey]} className={FRAME}>
        <p className="text-body break-words text-ink">{view.hint.text}</p>
        {view.hint.command ? <CommandLine command={view.hint.command} /> : null}
      </section>
    )
  }
  return (
    <section aria-labelledby="step-card-title" className={FRAME}>
      <div className="flex flex-col gap-1">
        <h2 id="step-card-title" className="text-h3 text-ink">
          {view.title}
        </h2>
        <p className="text-body break-words text-ink">{view.text}</p>
      </div>
      {view.commands.length > 0 ? (
        <div className="flex flex-col gap-2">
          {view.commands.map((command) => (
            <CommandLine key={command} command={command} />
          ))}
        </div>
      ) : null}
      {view.action ? (
        <div className="flex flex-wrap items-center gap-2">
          <LinkButton href={view.action.href} external>
            {view.action.label}
          </LinkButton>
        </div>
      ) : null}
    </section>
  )
}
