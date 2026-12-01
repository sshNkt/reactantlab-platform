import { copy, dashboardCopy } from "@/lib/copy"
import type { EarlierReview } from "@/lib/reviews/read"
import type { ReviewCardState } from "@/lib/reviews/screen"
import { ReviewCard } from "./review-card"

const { ticket } = dashboardCopy

type Props = {
  state: ReviewCardState
  earlier: ReadonlyArray<EarlierReview>
  now: Date
  /** Text of the hard block of the current report (RL-30), the same as the red plaque of the ticket; the card of a block shows it. */
  blockText?: string | null
}

/** Ana's review block under the PR: the card for the current state, the Advisory line only when there is an analysis (summary, remarks, rubrics), earlier reviews folded. */
export function ReviewSection({ state, earlier, now, blockText = null }: Props) {
  if (state.kind === "none" && earlier.length === 0) return null
  return (
    <section aria-label={copy.personas.ana.name} className="flex flex-col gap-3">
      <Current state={state} now={now} blockText={blockText} />
      {state.kind === "approved" && state.detail ? <p className="text-body-sm text-ink-muted">{ticket.advisory}</p> : null}
      {earlier.length > 0 ? (
        <details className="group rounded-md border border-border bg-surface">
          <summary className="cursor-pointer rounded-md p-3 text-body-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {ticket.earlierReviews} ({earlier.length})
          </summary>
          <div className="flex flex-col gap-3 p-3 pt-0">
            {earlier.map((item) => (
              <ReviewCard key={item.id} status="approved" at={item.at} now={now} detail={item.detail} />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  )
}

function Current({ state, now, blockText }: { state: ReviewCardState; now: Date; blockText: string | null }) {
  switch (state.kind) {
    case "pending":
      // The pulse runs only when the user has not asked for reduced motion (motion-safe).
      return (
        <p role="status" className="text-body-sm text-ink-muted motion-safe:animate-pulse">
          {ticket.reviewing}
        </p>
      )
    case "gave-up":
      return <p className="text-body-sm text-ink-muted">{ticket.reviewGaveUp}</p>
    case "blocked":
      return <ReviewCard status="changes-requested" at={state.at} now={now} block={blockText ?? (state.reason === "tests_or_ci_modified" ? ticket.notices.testsOrCiChanged : undefined)} />
    case "approved":
      return <ReviewCard status="approved" at={state.at} now={now} detail={state.detail} note={state.note} />
    case "none":
      return null
  }
}
