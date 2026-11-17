import { describe, expect, it } from "vitest"
import { formatRelativeTime } from "@/lib/dashboard/relative-time"

const NOW = new Date("2027-01-12T12:00:00Z")
const ago = (ms: number) => new Date(NOW.getTime() - ms)

describe("formatRelativeTime", () => {
  it("says 'now' within the first minute", () => {
    expect(formatRelativeTime(ago(10_000), NOW)).toBe("this minute")
  })

  it("formats minutes", () => {
    expect(formatRelativeTime(ago(5 * 60_000), NOW)).toBe("5 minutes ago")
  })

  it("formats hours", () => {
    expect(formatRelativeTime(ago(3 * 3_600_000), NOW)).toBe("3 hours ago")
  })

  it("says yesterday for one day", () => {
    expect(formatRelativeTime(ago(86_400_000), NOW)).toBe("yesterday")
  })

  it("formats several days", () => {
    expect(formatRelativeTime(ago(4 * 86_400_000), NOW)).toBe("4 days ago")
  })

  it("accepts ISO strings", () => {
    expect(formatRelativeTime("2027-01-12T11:00:00Z", NOW)).toBe("1 hour ago")
  })

  it("formats the future", () => {
    expect(formatRelativeTime(new Date(NOW.getTime() + 2 * 3_600_000), NOW)).toBe("in 2 hours")
  })
})
