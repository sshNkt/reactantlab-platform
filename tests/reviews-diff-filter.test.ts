import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { byteLength, filterForReview, filterLockfiles } from "@/lib/reviews/diff"

const section = (path: string, lines: string[]) => `diff --git a/${path} b/${path}\n${lines.join("\n")}\n`

describe("filterForReview", () => {
  it("replaces drizzle/meta json sections by one line and keeps SQL and other files", () => {
    const raw = section("lib/a.ts", ["+one"]) + section("drizzle/meta/0001_snapshot.json", ["+a", "+b"]) + section("drizzle/0001_x.sql", ["+create table t();"]) + section("drizzle/meta/_journal.json", ["+j"])
    const out = filterForReview(raw)
    expect(out).toBe(
      section("lib/a.ts", ["+one"]) +
        "(drizzle snapshot drizzle/meta/0001_snapshot.json changed, 3 lines omitted)\n" +
        section("drizzle/0001_x.sql", ["+create table t();"]) +
        "(drizzle snapshot drizzle/meta/_journal.json changed, 2 lines omitted)\n",
    )
  })

  it("still cuts lock files", () => {
    const raw = section("package-lock.json", ["+x"])
    expect(filterForReview(raw)).toBe(filterLockfiles(raw))
  })

  it("handles a path with a space and a nested path", () => {
    expect(filterForReview(section("drizzle/meta/my snap.json", ["+x"]))).toBe("(drizzle snapshot drizzle/meta/my snap.json changed, 2 lines omitted)\n")
    expect(filterForReview(section("drizzle/meta/sub/x.json", ["+x"]))).toContain("(drizzle snapshot drizzle/meta/sub/x.json")
  })

  it("does not touch foo/drizzle/meta, non-json files in drizzle/meta, or similar names", () => {
    const raw = section("foo/drizzle/meta/x.json", ["+x"]) + section("drizzle/meta/readme.md", ["+y"]) + section("drizzledata/meta/x.json", ["+z"])
    expect(filterForReview(raw)).toBe(raw)
  })

  it.each(["02-g2", "08b-m1-fixed", "09-m2"])("fixture %s is much smaller and has no snapshot content", (id) => {
    const raw = readFileSync(join(process.cwd(), "tests", "fixtures", "review-eval", id, "pr.diff"), "utf8")
    const out = filterForReview(raw)
    if (id === "02-g2") expect(raw).toContain("drizzle/meta")
    expect(byteLength(out)).toBeLessThan(byteLength(raw) - 2000)
    expect(out).not.toMatch(/^diff --git a\/drizzle\/meta\//m)
    expect(out).not.toMatch(/"dialect"|"prevId"|"tables":/)
  })
})
