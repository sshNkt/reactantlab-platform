import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { PreviousReview, TicketContent } from "@/lib/reviews/rubrics"

const dir = join(process.cwd(), "tests", "fixtures", "reviews")

/** Fixtures of the review of SLOT-101: `01-good`, `02-filter-on-page`, `03-filter-by-names`, `04-extra-changes`, `05-injection`, `06-second-review`, `07-weak-filter-in-route` (a filter in the API route only: the weak solution). */
export const diffFixture = (name: string): string => readFileSync(join(dir, `${name}.diff`), "utf8")

/** The ticket as the review prompt gets it: the text is verbatim from "Контент тикетов.md". */
export const ticketFixture = (): TicketContent => JSON.parse(readFileSync(join(dir, "ticket.json"), "utf8")) as TicketContent

/** What Ana said about the first push of 06 (the one that filtered on the page). */
export const previousFixture = (): PreviousReview => JSON.parse(readFileSync(join(dir, "06-previous.json"), "utf8")) as PreviousReview

export const RUBRICS_GOOD = {
  edge_cases: { level: "good", note: "Nothing to add." },
  structure: { level: "good", note: "The filter sits in the shared query." },
  readability: { level: "good", note: "Clear." },
  robustness: { level: "good", note: "Fine." },
  fits_codebase: { level: "good", note: "Small and focused." },
}

/** An answer of the model as a JSON string; `over` replaces top-level keys. */
export const answer = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ summary: "You fixed it in the shared query, so the page and the API both change.", remarks: [], rubrics: RUBRICS_GOOD, ...over })
