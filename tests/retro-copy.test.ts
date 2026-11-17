import { describe, expect, it } from "vitest"
import { dashboardCopy } from "@/lib/copy"

describe("dashboardCopy.retro.duration", () => {
  it("uses the singular for one day", () => {
    expect(dashboardCopy.retro.duration(1)).toBe("1 day")
  })

  it("uses the plural for zero days", () => {
    expect(dashboardCopy.retro.duration(0)).toBe("0 days")
  })

  it("uses the plural for several days", () => {
    expect(dashboardCopy.retro.duration(3)).toBe("3 days")
  })
})

describe("dashboardCopy.retro.tries", () => {
  it("uses the singular for one try", () => {
    expect(dashboardCopy.retro.tries(1)).toBe("1 try")
  })

  it("uses the plural for several tries", () => {
    expect(dashboardCopy.retro.tries(2)).toBe("2 tries")
  })
})
