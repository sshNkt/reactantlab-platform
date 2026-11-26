import { describe, expect, it } from "vitest"
import { computeCostUsd, estimateCostUsd } from "@/lib/ai/pricing"

const usage = (input: number, cacheRead = 0, cacheWrite = 0, output = 0) => ({ input, cacheRead, cacheWrite, output })

describe("computeCostUsd", () => {
  it("prices Sonnet 5.5 by the four rates", () => {
    // 1M each: 2.00 + 0.10 + 2.50 + 10.00
    expect(computeCostUsd("claude-sonnet-5-5", usage(1e6, 1e6, 1e6, 1e6))).toBeCloseTo(14.6, 6)
  })
  it("prices Haiku at the short rates up to 100K prompt tokens", () => {
    expect(computeCostUsd("claude-haiku-5-5", usage(1e5, 0, 0, 1e6))).toBeCloseTo(0.1 * 0.1 + 0.5, 6)
  })
  it("prices the whole Haiku request at the long rates above 100K", () => {
    expect(computeCostUsd("claude-haiku-5-5", usage(100_001, 0, 0, 1e6))).toBeCloseTo(0.100001 * 0.5 + 2.5, 6)
  })
  it("counts cache tokens toward the Haiku threshold", () => {
    const short = computeCostUsd("claude-haiku-5-5", usage(1000, 98_000, 1000, 0))
    const long = computeCostUsd("claude-haiku-5-5", usage(1000, 98_000, 1001, 0))
    expect(short).toBeCloseTo((1000 * 0.1 + 98_000 * 0.01 + 1000 * 0.125) / 1e6, 9)
    expect(long).toBeCloseTo((1000 * 0.5 + 98_000 * 0.05 + 1001 * 0.625) / 1e6, 9)
  })
})

describe("estimateCostUsd", () => {
  it.each(["claude-sonnet-5-5", "claude-haiku-5-5"] as const)("%s: the estimate covers the worst actual cost", (model) => {
    const maxOut = 4000
    const input = 50_000
    const worst = [usage(input, 0, 0, maxOut), usage(0, input, 0, maxOut), usage(0, 0, input, maxOut)]
    for (const u of worst) expect(estimateCostUsd(model, input, maxOut)).toBeGreaterThanOrEqual(computeCostUsd(model, u))
  })
})
