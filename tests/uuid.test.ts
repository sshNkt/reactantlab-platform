import { describe, expect, it } from "vitest"
import { isUuid, onlyUuids } from "@/lib/uuid"

const GOOD = "0f8fad5b-d9cb-469f-a165-70867728950e"

describe("strict uuid", () => {
  it("accepts a real uuid in either case", () => {
    expect(isUuid(GOOD)).toBe(true)
    expect(isUuid(GOOD.toUpperCase())).toBe(true)
  })

  it("rejects what the old loose pattern let through (36 hex digits and dashes in any place) and non-strings", () => {
    expect(isUuid("-".repeat(36))).toBe(false)
    expect(isUuid("a".repeat(36))).toBe(false)
    expect(isUuid(`${GOOD},memory_id.is.null`)).toBe(false)
    expect(isUuid(`${GOOD} `)).toBe(false)
    expect(isUuid(null)).toBe(false)
    expect(isUuid(5)).toBe(false)
  })

  it("onlyUuids drops everything that is not a strict uuid (the feed filter of deleted notes)", () => {
    expect(onlyUuids([GOOD, "-".repeat(36), "a".repeat(36), "x"])).toEqual([GOOD])
  })
})
