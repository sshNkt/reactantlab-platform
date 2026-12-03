import { describe, expect, it } from "vitest"
import { REVIEW_DRAIN_MIN_LEFT_MS, hasTimeForReviewDrain } from "@/lib/tickets/cron-budget"

describe("hasTimeForReviewDrain (RL-16, S2)", () => {
  const START = 1_000_000
  it("drains when at least 75 s of the route limit are left", () => {
    expect(hasTimeForReviewDrain(START, START + 20_000, 150)).toBe(true)
    expect(hasTimeForReviewDrain(START, START + 150_000 - REVIEW_DRAIN_MIN_LEFT_MS, 150)).toBe(true)
  })
  it("skips the drain (the next sweep takes the reviews) when less is left", () => {
    expect(hasTimeForReviewDrain(START, START + 150_000 - REVIEW_DRAIN_MIN_LEFT_MS + 1, 150)).toBe(false)
    // deletions 30 s + sweep 45 s + overhead: 80 s used leaves 70 s
    expect(hasTimeForReviewDrain(START, START + 80_000, 150)).toBe(false)
  })
})
