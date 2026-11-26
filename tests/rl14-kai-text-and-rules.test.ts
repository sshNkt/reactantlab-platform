import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { noticeOf } from "@/lib/dashboard/criteria-view"
import { feedEvent } from "@/lib/dashboard/feed"
import { stepHint } from "@/lib/dashboard/step-hint"
import { ticketByCustomBranch, ticketCodeOfBranch } from "@/lib/tickets/branch"
import type { TestsResult } from "@/lib/tickets/types"
import { BOT_AUTHOR, fakeKai } from "./stubs/kai"
import { SAFE_BRANCH } from "@/lib/tickets/reconcile"
import { evMirrored as ev, openPull, pullPayload, world } from "./stubs/ticket-world"

describe("feed: Kai's PR", () => {
  it("kai_pr_opened reads 'Kai opened PR #N for <CODE>' and links to the ticket", () => {
    const e = feedEvent({ id: "1", kind: "kai_pr_opened", params: { pr: 50, ticket: "SLOT-202" }, url: "https://github.com/o/r/pull/50", created_at: "2027-01-12T10:00:00Z" })
    expect(e?.text).toBe("Kai opened PR #50 for SLOT-202")
    expect(e?.href).toBe("/app/ticket?ticket=SLOT-202")
    expect(feedEvent({ id: "1", kind: "kai_pr_opened", params: { ticket: "SLOT-202" }, url: null, created_at: "2027-01-12T10:00:00Z" })).toBeNull()
  })
})

describe("step hints of a code_review ticket", () => {
  const b = "kai/cancel-booking"
  it("Branch waits for Kai's PR, Push fetches his branch, PR has no hint, Merge asks to approve", () => {
    expect(stepHint("branch", b, "code_review")).toEqual({ text: "Kai is opening a pull request for this ticket. It shows up here in a minute." })
    expect(stepHint("push", b, "code_review")).toEqual({ text: "Get Kai's branch, fix the failing criteria and push:", command: "git fetch origin && git switch kai/cancel-booking" })
    expect(stepHint("pr", b, "code_review")).toBeUndefined()
    expect(stepHint("merge", b, "code_review")).toEqual({ text: "Tests passed. Approve Kai's pull request on GitHub, then merge it." })
  })
  it("Tests and Read are as for any ticket", () => {
    expect(stepHint("tests", b, "code_review")).toEqual({ text: "Tests run on every push. Results show up here." })
    expect(stepHint("read", b, "code_review")).toBeUndefined()
    expect(stepHint(null, b, "code_review")).toBeUndefined()
  })
  it("other types keep their hints and commands", () => {
    for (const type of [undefined, "feature", "bugfix"]) {
      expect(stepHint("branch", "slot-102-x", type)).toEqual({ text: "Create the ticket branch:", command: "git checkout -b slot-102-x" })
      expect(stepHint("push", "slot-102-x", type)).toEqual({ text: "Push your branch:", command: "git push -u origin slot-102-x" })
      expect(stepHint("pr", "slot-102-x", type)).toEqual({ text: "Open a pull request for your branch on GitHub." })
      expect(stepHint("merge", "slot-102-x", type)).toEqual({ text: "Tests passed. Merge the pull request on GitHub." })
    }
  })
})

describe("'no tests' notice", () => {
  const noTests = { version: 1, status: "error", error_kind: "no_tests", block_reason: null, passed: 0, total: 0, head_sha: "h", ticket: "SLOT-202", run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T10:00:00Z" }, criteria: [] } as TestsResult
  it("code_review: keep the code in the PR title", () => {
    expect(noticeOf(noTests, "SLOT-202", "SLOT", "code_review")).toEqual({ text: "No tests ran for this ticket. Keep SLOT-202 in the pull request title and push again.", hard: false })
  })
  it("other types: the branch-name text, unchanged", () => {
    for (const type of [undefined, "feature", "bugfix"]) expect(noticeOf(noTests, "SLOT-102", "SLOT", type)?.text).toBe("No tests ran for this ticket. Name your branch slot-102-… and push again.")
  })
})

describe("branch recognition by branch_name", () => {
  const tickets = [
    { code: "SLOT-201", branch_name: "slot-201-cart" },
    { code: "SLOT-202", branch_name: "kai/cancel-booking" },
  ]
  it("exact name only, with or without refs/heads/; a template branch name is never matched by name", () => {
    expect(ticketByCustomBranch(tickets, "kai/cancel-booking", "SLOT")?.code).toBe("SLOT-202")
    expect(ticketByCustomBranch(tickets, "refs/heads/kai/cancel-booking", "SLOT")?.code).toBe("SLOT-202")
    expect(ticketByCustomBranch(tickets, "kai/cancel-booking-2", "SLOT")).toBeNull()
    expect(ticketByCustomBranch(tickets, "slot-201-cart", "SLOT")).toBeNull()
    expect(ticketCodeOfBranch(tickets, "slot-201-anything", "SLOT")).toBe("SLOT-201")
    expect(ticketCodeOfBranch(tickets, "kai/cancel-booking", "SLOT")).toBe("SLOT-202")
    expect(ticketCodeOfBranch(tickets, "main", "SLOT")).toBeNull()
  })
})

describe("only-open rule ignores PRs opened by OUR App, not by other bots", () => {
  async function open(authorOf4: { id: number; login: string } | undefined) {
    const w = world()
    await w.start()
    const deps = { ...w.deps, kai: fakeKai(w).deps }
    w.pulls.set(3, openPull(3, { headRef: "my-fix", headSha: "aaa" }))
    w.pulls.set(4, openPull(4, { headRef: "bot-work", headSha: "bbb", author: authorOf4 }))
    await ev({ deps, pulls: w.pulls }, "pull_request", "opened", pullPayload(3, "my-fix", "aaa", "Fix"))
    return w
  }
  it("the student's PR is linked although Kai's PR is open too", async () => {
    expect((await open(BOT_AUTHOR)).byCode("SLOT-101").pr_number).toBe(3)
  })
  it("a PR of another bot (Dependabot) still counts: two open PRs, nothing is linked", async () => {
    expect((await open({ id: 49699333, login: "dependabot[bot]" })).byCode("SLOT-101").pr_number).toBeNull()
  })
  it("two PRs of people still block it", async () => {
    expect((await open({ id: 7, login: "someone" })).byCode("SLOT-101").pr_number).toBeNull()
    expect((await open(undefined)).byCode("SLOT-101").pr_number).toBeNull()
  })
})

describe("start of the run is rounded down to the second", () => {
  it("a PR created in the same second as the run counts (the run starts at .900, the PR at .000 of GitHub's second)", async () => {
    const w = world({ runs: [{ created_at: "2027-01-11T14:00:00.900Z" }] })
    await w.start()
    w.pulls.set(3, openPull(3, { headRef: "my-fix", headSha: "aaa", createdAt: "2027-01-11T14:00:00Z" }))
    await ev(w, "pull_request", "opened", pullPayload(3, "my-fix", "aaa", "Fix"))
    expect(w.byCode("SLOT-101").pr_number).toBe(3)
  })
  it("a PR of the second before does not", async () => {
    const w = world({ runs: [{ created_at: "2027-01-11T14:00:00.900Z" }] })
    await w.start()
    w.pulls.set(3, openPull(3, { headRef: "my-fix", headSha: "aaa", createdAt: "2027-01-11T13:59:59Z" }))
    await ev(w, "pull_request", "opened", pullPayload(3, "my-fix", "aaa", "Fix"))
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
  })
})

describe("RL-14 migration", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261126120000_rl14_kai_pr.sql"), "utf8")
  const previous = readFileSync(join(process.cwd(), "supabase/migrations/20261118150000_activity_merged_unpassed.sql"), "utf8")
  const kinds = (s: string) => [...(/check \(kind in \(([^)]*)\)/.exec(s)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
  it("adds kai_pr_opened and keeps every earlier kind", () => {
    const now = kinds(sql)
    expect(now).toContain("kai_pr_opened")
    for (const k of kinds(previous)) expect(now).toContain(k)
    expect(now).toHaveLength(kinds(previous).length + 1)
  })
})

describe("SAFE_BRANCH", () => {
  it("lets Kai's branch and the template branches through", () => {
    for (const name of ["kai/cancel-booking", "slot-101-fix", "a.b_c/d-e"]) expect(SAFE_BRANCH.test(name)).toBe(true)
  })
  it("rejects '..', '?', '#', '%', spaces and a slash at either end", () => {
    for (const name of ["a/../b", "a..b", "a?b", "a#b", "a%2Fb", "a b", "/a", "a/", ""]) expect(SAFE_BRANCH.test(name)).toBe(false)
  })
})
