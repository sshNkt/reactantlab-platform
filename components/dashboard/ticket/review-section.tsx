import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import type { ReviewView } from "@/lib/dashboard/types"
import { ReviewCard } from "./review-card"

const { ticket } = dashboardCopy

type Props = { review: ReviewView; earlier: ReadonlyArray<ReviewView>; now: Date }

/** Latest review plus the advisory note; earlier reviews are collapsed. */
export function ReviewSection({ review, earlier, now }: Props) {
  return (
    <section className="flex flex-col gap-3">
      <ReviewCard review={review} now={now} />
      <p className="text-body-sm text-ink-muted">{ticket.advisory}</p>
      {earlier.length > 0 ? (
        <Accordion>
          <AccordionItem value="earlier">
            <AccordionTrigger>
              {ticket.earlierReviews} ({earlier.length})
            </AccordionTrigger>
            <AccordionContent className="flex flex-col gap-3">
              {earlier.map((item) => (
                <ReviewCard key={item.at} review={item} now={now} />
              ))}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
    </section>
  )
}
