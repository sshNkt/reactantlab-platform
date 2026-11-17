import { describe, expect, it } from "vitest"
import { dashboardCopy } from "@/lib/copy"

describe("dashboardCopy.retro.duration", () => {
  it("uses the singular for one day", () => {
    expect(dashboardCopy.retro.duration(1)).toBe("1 day")
  })

  it("uses the plural for several days", () => {
    expect(dashboardCopy.retro.duration(3)).toBe("3 days")
  })
})
