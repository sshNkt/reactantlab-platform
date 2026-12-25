import { describe, expect, it, vi } from "vitest"
import { isSafeRepoPath, noticeOf, restoreCommandsOf } from "@/lib/dashboard/criteria-view"
import { decideBlock } from "@/lib/tickets/blocks"
import type { PullFile, PullFiles } from "@/lib/tickets/github"
import { recordBlockSafe } from "@/lib/tickets/record-block"
import type { BlockDetail, TestsResult } from "@/lib/tickets/types"
import { FAKE, addedPatch } from "./stubs/fake-secrets"

const file = (path: string, over: Partial<PullFile> = {}): PullFile => ({ path, previousPath: null, status: "modified", changes: 1, patch: null, ...over })
const listing = (files: PullFile[], truncated = false): PullFiles => ({
  paths: files.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path])),
  files,
  truncated,
})
const detailOf = (files: PullFile[], truncated = false) => decideBlock(listing(files, truncated), null, 3).block?.detail

describe("decideBlock: protected files (RL-68)", () => {
  it("package-lock.json modified: path, count and restorable", () => {
    expect(detailOf([file("package-lock.json")])).toEqual({ paths: ["package-lock.json"], count: 1, limit: null, restorable: true })
  })
  it("an added file is not restorable", () => {
    expect(detailOf([file("tests/x.test.ts", { status: "added" })])).toMatchObject({ paths: ["tests/x.test.ts"], restorable: false })
    expect(detailOf([file(".github/a.yml", { status: "copied" })])).toMatchObject({ restorable: false })
  })
  it("removed and changed are restorable", () => {
    expect(detailOf([file("tests/a.ts", { status: "removed" })])).toMatchObject({ restorable: true })
    expect(detailOf([file("tests/a.ts", { status: "changed" })])).toMatchObject({ restorable: true })
  })
  it("a rename out of tests/ keeps both paths and is not restorable", () => {
    const d = detailOf([file("src/a.ts", { status: "renamed", previousPath: "tests/a.ts" })])
    expect(d).toEqual({ paths: ["tests/a.ts"], count: 1, limit: null, restorable: false })
  })
  it("a rename into tests/ is not restorable; both protected paths are counted", () => {
    const d = detailOf([file("tests/b.ts", { status: "renamed", previousPath: "tests/a.ts" })])
    expect(d).toMatchObject({ paths: ["tests/b.ts", "tests/a.ts"], count: 2, restorable: false })
    expect(detailOf([file("tests/b.ts", { status: "renamed", previousPath: "src/a.ts" })])).toMatchObject({ paths: ["tests/b.ts"], restorable: false })
  })
  it("a mix: one added file spoils restorable; unprotected files are not listed", () => {
    expect(detailOf([file("src/a.ts"), file("package.json"), file("tests/n.ts", { status: "added" })])).toMatchObject({ paths: ["package.json", "tests/n.ts"], count: 2, restorable: false })
    expect(detailOf([file("src/a.ts"), file("package.json"), file(".github/w.yml")])).toMatchObject({ paths: ["package.json", ".github/w.yml"], restorable: true })
  })
  it("a path without an entry in files is not restorable", () => {
    const l: PullFiles = { paths: ["tests/a.ts"], files: [], truncated: false }
    expect(decideBlock(l, null, 3).block?.detail).toMatchObject({ paths: ["tests/a.ts"], restorable: false })
  })
  it("more than 20 paths: 20 kept, the real count", () => {
    const many = Array.from({ length: 25 }, (_, i) => file(`tests/${i}.ts`))
    const d = detailOf(many) as BlockDetail
    expect(d.paths).toHaveLength(20)
    expect(d.count).toBe(25)
  })
  it("a path longer than 300 chars is not restorable", () => {
    expect(detailOf([file(`tests/${"a".repeat(300)}.ts`)])).toMatchObject({ restorable: false })
  })
  it("a cut list: reason kept, no detail", () => {
    expect(decideBlock(listing([file("tests/a.ts")], true), null, 3).block).toEqual({ reason: "tests_or_ci_modified", detail: null })
  })
  it("a secret is still first; outside the ticket is unchanged", () => {
    expect(decideBlock(listing([file("tests/a.ts", { patch: addedPatch(FAKE.github()) })]), null, 3).block?.reason).toBe("secret_in_code")
    const four = ["a.md", "b.md", "c.md", "d.md"].map((p) => file(p))
    expect(decideBlock(listing(four), ["src/**"], 3).block).toEqual({ reason: "diff_outside_ticket", detail: { paths: ["a.md", "b.md", "c.md", "d.md"], count: 4, limit: 3 } })
  })
})

const report = (block_detail?: unknown, over: Partial<TestsResult> = {}): TestsResult =>
  ({
    version: 1, status: "error", error_kind: null, block_reason: "tests_or_ci_modified", passed: 0, total: 0, head_sha: "h1", pr_number: 5, ticket: "SLOT-102",
    run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T14:32:00Z" }, criteria: [], block_detail, ...over,
  }) as unknown as TestsResult
const det = (paths: string[], extra: Record<string, unknown> = {}) => ({ paths, count: paths.length, limit: null, restorable: true, ...extra })
const FALLBACK = "This PR changes tests or CI settings. Revert the changes in .github/, tests/, package.json and package-lock.json, then push again."

describe("the plaque text (RL-68)", () => {
  const text = (d: unknown) => noticeOf(report(d), "SLOT-102", "SLOT")?.text
  it("lists the paths, five at most", () => {
    expect(text(det(["package.json"]))).toBe("Your tests ran, but they don't count: this pull request changes protected files: package.json. Restore them and push again.")
    expect(text(det(["a", "b", "c", "d", "e"]))).toContain("files: a, b, c, d, e. Restore")
    expect(text(det(["a", "b", "c", "d", "e", "f"]))).toContain("files: a, b, c, d, e and 1 more. Restore")
    expect(text(det(Array.from({ length: 20 }, (_, i) => `p${i}`), { count: 25 }))).toContain("p4 and 20 more. Restore")
  })
  it("no detail or no paths: the fallback", () => {
    expect(text(undefined)).toBe(FALLBACK)
    expect(text({ paths: [], count: 0, limit: null })).toBe(FALLBACK)
  })
})

describe("the restore commands (RL-68)", () => {
  const cmds = (d: unknown, over: Partial<TestsResult> = {}) => restoreCommandsOf(report(d, over))
  it("four commands, verbatim", () => {
    expect(cmds(det(["package.json", "tests/a.ts"]))).toEqual([
      "git fetch origin",
      "git checkout origin/main -- package.json tests/a.ts",
      'git commit -m "Restore protected files"',
      "git push",
    ])
    expect(noticeOf(report(det(["package.json"])), "SLOT-102", "SLOT")?.commands).toHaveLength(4)
  })
  it("none when not restorable, missing or not a boolean true", () => {
    const P = ["package.json", "package-lock.json", "tests/a.test.ts"]
    expect(cmds(det(P))).not.toBeNull()
    expect(cmds(det(P, { restorable: false }))).toBeNull()
    expect(cmds({ paths: P, count: 3, limit: null })).toBeNull()
    expect(cmds(det(P, { restorable: "true" }))).toBeNull()
    expect(cmds(det(P, { restorable: 1 }))).toBeNull()
    expect(noticeOf(report(det(P)), "SLOT-102", "SLOT")?.commands).toHaveLength(4)
    expect(noticeOf(report(det(P, { restorable: false })), "SLOT-102", "SLOT")?.commands).toBeUndefined()
  })
  it("none when paths are missing, cut, or the reason is another", () => {
    const P = ["package.json"]
    expect(cmds(det(P))).toHaveLength(4)
    expect(cmds(det([]))).toBeNull()
    expect(cmds(undefined)).toBeNull()
    expect(cmds(det(P, { count: 2 }))).toBeNull()
    expect(cmds(det(P, { count: 25 }))).toBeNull()
    expect(cmds(det(P), { block_reason: "diff_outside_ticket" })).toBeNull()
    expect(cmds(det(P), { block_reason: "secret_in_code" })).toBeNull()
    expect(restoreCommandsOf(null)).toBeNull()
  })
  it.each(["a b", "a;b", "$(x)", 'a"b', "a'b", "a`b", "a\nb", "-rf", "../x", "a/../b", "/etc/x", "тест.ts", "a&b", "a|b", "a*", "", ".", "./package.json", "tests/./a.ts", "tests//a.ts", "tests/", "/tests/a.ts"])("none for the unsafe path %j", (p) => {
    expect(isSafeRepoPath(p)).toBe(false)
    expect(cmds(det(["package.json", p]))).toBeNull()
  })
  it("a path of 300 chars (maybe cut) is unsafe; a normal one is safe", () => {
    expect(isSafeRepoPath("a".repeat(300))).toBe(false)
    expect(isSafeRepoPath(".github/workflows/grade.yml")).toBe(true)
  })
  it("a safe path that is not protected gives no commands", () => {
    expect(isSafeRepoPath("lib/a.ts")).toBe(true)
    expect(cmds(det(["lib/a.ts"]))).toBeNull()
    expect(cmds(det(["package.json", "lib/a.ts"]))).toBeNull()
  })
  it("the length limit is the same on both sides: 299 chars is fine, exactly 300 is neither safe nor restorable", () => {
    const at = (n: number) => `tests/${"a".repeat(n - 6)}`
    expect(isSafeRepoPath(at(299))).toBe(true)
    expect(isSafeRepoPath(at(300))).toBe(false)
    expect(detailOf([file(at(299))])).toMatchObject({ restorable: true })
    expect(detailOf([file(at(300))])).toMatchObject({ restorable: false })
  })
})

describe("recordBlock keeps the protected paths", () => {
  it("passes paths of a tests_or_ci_modified report to the store", async () => {
    const recordBlock = vi.fn(async () => {})
    await recordBlockSafe({ recordBlock }, { id: "r1" }, "u1", report(det(["package.json"])))
    expect(recordBlock).toHaveBeenCalledWith(expect.objectContaining({ reason: "tests_or_ci_modified", paths: ["package.json"] }))
  })
})
