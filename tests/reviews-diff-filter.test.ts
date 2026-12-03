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

  it("cuts only _journal.json and <n>_snapshot.json directly in drizzle/meta", () => {
    expect(filterForReview(section("drizzle/meta/0012_snapshot.json", ["+x"]))).toBe("(drizzle snapshot drizzle/meta/0012_snapshot.json changed, 2 lines omitted)\n")
    const raw = section("drizzle/meta/names.json", ["+x"]) + section("drizzle/meta/sub/0001_snapshot.json", ["+y"]) + section("drizzle/meta/my 0001_snapshot.json", ["+z"])
    expect(filterForReview(raw)).toBe(raw)
  })

  it("does not touch foo/drizzle/meta, non-json files in drizzle/meta, or similar names", () => {
    const raw = section("foo/drizzle/meta/x.json", ["+x"]) + section("drizzle/meta/readme.md", ["+y"]) + section("drizzledata/meta/x.json", ["+z"])
    expect(filterForReview(raw)).toBe(raw)
  })

  it("does not replace a rename or a copy, whatever the paths", () => {
    const rename = "diff --git a/drizzle/0001.sql b/drizzle/meta/0001_snapshot.json\nsimilarity index 90%\nrename from drizzle/0001.sql\nrename to drizzle/meta/0001_snapshot.json\n+x\n"
    const copy = "diff --git a/lib/a.ts b/drizzle/meta/_journal.json\nsimilarity index 90%\ncopy from lib/a.ts\ncopy to drizzle/meta/_journal.json\n+x\n"
    const snapToSql = "diff --git a/drizzle/meta/0001_snapshot.json b/drizzle/0001.sql\nsimilarity index 90%\nrename from drizzle/meta/0001_snapshot.json\nrename to drizzle/0001.sql\n+x\n"
    const lockRename = "diff --git a/package-lock.json b/old/package-lock.json\nsimilarity index 90%\nrename from package-lock.json\nrename to old/package-lock.json\n+x\n"
    const samePathRename = "diff --git a/drizzle/meta/0001_snapshot.json b/drizzle/meta/0001_snapshot.json\nrename from drizzle/meta/0001_snapshot.json\nrename to drizzle/meta/0001_snapshot.json\n+x\n"
    for (const raw of [rename, copy, snapToSql, lockRename, samePathRename]) expect(filterForReview(raw)).toBe(raw)
  })

  it("is not fooled by a path with ' b/' inside", () => {
    const raw = section("src/x b/drizzle/meta/0001_snapshot.json", ["+x"])
    expect(filterForReview(raw)).toBe(raw)
    const lock = section("src/x b/package-lock.json", ["+x"])
    expect(filterForReview(lock)).toContain("(lockfile src/x b/package-lock.json changed")
  })

  it("keeps an ambiguous header as it is", () => {
    const raw = 'diff --git "a/drizzle/meta/0001_snapshot.json" "b/drizzle/meta/0001_snapshot.json"\n+x\n'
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
