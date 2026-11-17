import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import type { MockReview } from "@/lib/mock"
import { ReviewCard } from "./review-card"

const { ticket } = dashboardCopy

type Props = { review: MockReview; earlier: ReadonlyArray<MockReview> }

/** Latest review plus the advisory note; earlier reviews are collapsed. */
export function ReviewSection({ review, earlier }: Props) {
  return (
    <section className="flex flex-col gap-3">
      <ReviewCard review={review} />
      <p className="text-body-sm text-ink-muted">{ticket.advisory}</p>
      {earlier.length > 0 ? (
        <Accordion>
          <AccordionItem value="earlier">
            <AccordionTrigger>
              {ticket.earlierReviews} ({earlier.length})
            </AccordionTrigger>
            <AccordionContent className="flex flex-col gap-3">
              {earlier.map((item) => (
                <ReviewCard key={item.at} review={item} />
              ))}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
    </section>
  )
}
