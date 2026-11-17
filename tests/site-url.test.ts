import { describe, expect, it } from "vitest"
import { parseSiteUrl } from "@/lib/supabase/env.server"

describe("parseSiteUrl", () => {
  it.each([
    ["http://localhost:3000", "http://localhost:3000"],
    ["https://example.com/", "https://example.com"],
    ["https://example.com", "https://example.com"],
  ])("normalizes %s", (input, out) => {
    expect(parseSiteUrl(input)).toBe(out)
  })

  it.each([undefined, "", "not a url", "ftp://example.com", "https://example.com/app", "https://example.com/?a=1", "https://u:p@example.com"])(
    "rejects %s",
    (input) => {
      expect(() => parseSiteUrl(input)).toThrow()
    }
  )
})
