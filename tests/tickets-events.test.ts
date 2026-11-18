import { describe, expect, it } from "vitest"
import { handleTicketEvent } from "@/lib/tickets/handle-event"
import { openPull, pullPayload, pushPayload, world, passReport } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
const ev = (w: World, event: string, action: string | null, payload: Record<string, unknown>) => handleTicketEvent(w.deps, event, action, payload)
const kinds = (w: World) => w.activity.map((a) => a.kind)

/** Opens and merges a PR for the ticket through the event handlers (the first unlocked ticket by position). */
async function mergeTicket(w: World, code: string, pr: number, passed = true) {
  const branch = `${code.toLowerCase()}-work`
  await ev(w, "pull_request", "opened", pullPayload(pr, branch, `sha-${pr}`))
  if (passed) passReport(w, code, `sha-${pr}`, 900 + pr)
  await ev(w, "pull_request", "closed", pullPayload(pr, branch, `sha-${pr}`, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
}

describe("sprint start", () => {
  it("opens the first ticket, locks the rest and writes the feed line once", async () => {
    const w = world()
    await w.start()
    await w.start()
    expect(w.ticketRuns.size).toBe(3)
    expect(["SLOT-101", "SLOT-102", "SLOT-103"].map((c) => w.byCode(c).status)).toEqual(["open", "locked", "locked"])
    expect(w.byCode("SLOT-101").started_at).not.toBeNull()
    expect(w.activity.filter((a) => a.kind === "sprint_started")).toHaveLength(1)
    expect(w.activity[0].params).toEqual({ sprint: 1 })
  })

  it("catches up a run that has no ticket runs when an event arrives", async () => {
    const w = world()
    await ev(w, "push", null, pushPayload("slot-101-fix"))
    expect(w.ticketRuns.size).toBe(3)
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })
})

describe("push", () => {
  it("records Branch once and Push every time with commits; open becomes in_progress", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-services", { commits: [] }))
    const t = w.byCode("SLOT-101")
    expect(t).toMatchObject({ status: "in_progress", branch: "slot-101-services" })
    expect(t.branch_pushed_at).not.toBeNull()
    expect(t.pushed_at).toBeNull()

    w.clock.now += 60_000
    await ev(w, "push", null, pushPayload("slot-101-services", { head_commit: { timestamp: "2000-01-01T00:00:00Z" } }))
    // the time is the server's, not the commit's; a repeated push to the same branch adds no line
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-services", pushed_at: new Date(w.clock.now).toISOString() })
    expect(w.activity.filter((a) => a.kind === "branch_pushed")).toHaveLength(1)
    expect(w.activity.find((a) => a.kind === "branch_pushed")?.params).toEqual({ ticket: "SLOT-101", branch: "slot-101-services" })
  })

  it("branch follows the last branch pushed with commits; each branch gets its feed line once; Branch time stays the first", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-services-page-2", { commits: [] }))
    const first = w.byCode("SLOT-101").branch_pushed_at
    // a created branch without commits does not replace the branch of the ticket
    await ev(w, "push", null, pushPayload("slot-101-services-page-3", { commits: [] }))
    expect(w.byCode("SLOT-101").branch).toBe("slot-101-services-page-2")
    w.clock.now += 60_000
    await ev(w, "push", null, pushPayload("slot-101-services-page-3"))
    await ev(w, "push", null, pushPayload("slot-101-services-page-3"))
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-services-page-3", branch_pushed_at: first })
    const lines = w.activity.filter((a) => a.kind === "branch_pushed").map((a) => a.params.branch)
    expect(lines).toEqual(["slot-101-services-page-2", "slot-101-services-page-3"])
  })

  it("ignores deleted branches, other branches and locked tickets", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-x", { deleted: true }))
    await ev(w, "push", null, pushPayload("feature/foo"))
    await ev(w, "push", null, pushPayload("slot-102-free-slots"))
    await ev(w, "push", null, pushPayload("slot-999-unknown"))
    expect(w.ticketRuns.size).toBe(3)
    expect([w.byCode("SLOT-101").branch, w.byCode("SLOT-102").branch]).toEqual([null, null])
    expect(w.byCode("SLOT-101").status).toBe("open")
    expect(kinds(w)).toEqual(["sprint_started"])
  })

  it("ignores an unknown repository", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, { ...pushPayload("slot-101-x"), repository: { id: 1, full_name: "org/other" } })
    expect(w.byCode("SLOT-101").branch).toBeNull()
  })
})

describe("linking a pull request", () => {
  it("1: by the branch name", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "SLOT-101-fix", "aaa", "No code here"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 3, head_sha: "aaa", status: "in_progress" })
    expect(w.activity.find((a) => a.kind === "pr_opened")).toMatchObject({ params: { pr: 3, ticket: "SLOT-101" }, url: "https://github.com/org/slotly-octo/pull/3" })
  })

  it("2: by SLOT-NNN in the title when the branch has no code", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "my-fix", "aaa", "slot-101: fix the page"))
    expect(w.byCode("SLOT-101").pr_number).toBe(3)
  })

  it("3: the only ticket in work and the only open PR", async () => {
    const w = world()
    await w.start()
    w.pulls.set(3, openPull(3, { headRef: "my-fix", headSha: "aaa" }))
    await ev(w, "pull_request", "opened", pullPayload(3, "my-fix", "aaa", "Fix"))
    expect(w.byCode("SLOT-101").pr_number).toBe(3)
  })

  it("3: not linked when there are two open PRs", async () => {
    const w = world()
    await w.start()
    for (const n of [3, 4]) w.pulls.set(n, openPull(n, { headRef: `b${n}`, headSha: "aaa" }))
    await ev(w, "pull_request", "opened", pullPayload(3, "b3", "aaa", "Fix"))
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
    expect(kinds(w)).toEqual(["sprint_started"])
  })

  it("a PR for a locked ticket is not linked and the feed says why", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(4, "slot-103-booking", "bbb", "Booking"))
    await ev(w, "pull_request", "opened", pullPayload(4, "slot-103-booking", "bbb", "Booking"))
    expect(w.byCode("SLOT-103").pr_number).toBeNull()
    const note = w.activity.filter((a) => a.kind === "pr_not_linked")
    expect(note).toHaveLength(1)
    expect(note[0].params).toEqual({ pr: 4, ticket: "SLOT-103", after: "SLOT-102" })
  })

  it("the feed line about the PR is written once, only on opened / reopened", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "synchronize", pullPayload(3, "slot-101-fix", "a1"))
    expect(kinds(w)).not.toContain("pr_opened")
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-fix", "a1"))
    await ev(w, "pull_request", "reopened", pullPayload(3, "slot-101-fix", "a1"))
    expect(w.activity.filter((a) => a.kind === "pr_opened")).toHaveLength(1)
  })

  it("synchronize records the new head and sends an in_review ticket back to in_progress", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-fix", "a1"))
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "in_review"
    await ev(w, "pull_request", "synchronize", pullPayload(3, "slot-101-fix", "a2"))
    expect(w.byCode("SLOT-101")).toMatchObject({ head_sha: "a2", status: "in_progress", pr_number: 3 })
  })

  it("the newest open PR of a ticket takes over; an older one (opened late, reopened or synchronized) does not", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-fix", "a1"))
    await ev(w, "pull_request", "opened", pullPayload(7, "slot-101-fix-2", "a9"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 7, head_sha: "a9" })
    await ev(w, "pull_request", "reopened", pullPayload(3, "slot-101-fix", "a1"))
    await ev(w, "pull_request", "synchronize", pullPayload(3, "slot-101-fix", "a2"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 7, head_sha: "a9" })
  })
})

describe("fork pull requests", () => {
  const fork = (n: number, branch: string, extra: Record<string, unknown> = {}) => {
    const p = pullPayload(n, branch, "f1", "SLOT-101 evil", extra)
    return { ...p, pull_request: { ...p.pull_request, head: { ...p.pull_request.head, repo: { id: 555 } } } }
  }
  it("is never linked, whatever its branch or title", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", fork(3, "slot-101-evil"))
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
    expect(kinds(w)).toEqual(["sprint_started"])
  })
  it("a merged fork PR does not close a ticket, even with the number of the linked PR", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-ok", "ok1"))
    await ev(w, "pull_request", "closed", fork(3, "slot-101-ok", { merged: true }))
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })
  it("a PR from the same repository (any author) is linked", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-ok", "ok1"))
    expect(w.byCode("SLOT-101").pr_number).toBe(3)
  })
})

describe("merge", () => {
  it("closes the ticket, opens the next one, moves the day once", async () => {
    const w = world()
    await w.start()
    await mergeTicket(w, "SLOT-101", 1)
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", merged_at: "2027-01-12T10:00:00.000Z" })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.byCode("SLOT-102").started_at).not.toBeNull()
    expect(w.byCode("SLOT-103").status).toBe("locked")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.find((a) => a.kind === "merged")?.params).toEqual({ ticket: "SLOT-101" })
  })

  it("a repeated merge event changes nothing", async () => {
    const w = world()
    await w.start()
    await mergeTicket(w, "SLOT-101", 1)
    const closed = pullPayload(1, "slot-101-work", "sha-1", "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" })
    await ev(w, "pull_request", "closed", closed)
    await ev(w, "pull_request", "closed", closed)
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
    expect(w.byCode("SLOT-103").status).toBe("locked")
  })

  it("two merge events at the same time move the day once", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-work", "sha-1"))
    passReport(w, "SLOT-101", "sha-1")
    const closed = pullPayload(1, "slot-101-work", "sha-1", "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" })
    await Promise.all([ev(w, "pull_request", "closed", closed), ev(w, "pull_request", "closed", closed)])
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
  })

  it("the last merge completes the sprint once", async () => {
    const w = world()
    await w.start()
    await mergeTicket(w, "SLOT-101", 1)
    await mergeTicket(w, "SLOT-102", 2)
    await mergeTicket(w, "SLOT-103", 3)
    const run = w.sprintRuns.get("sr1")!
    expect(run.completed_at).not.toBeNull()
    expect(run.current_day).toBe(3)
    expect(w.activity.filter((a) => a.kind === "sprint_done")).toHaveLength(1)
    expect(w.activity.find((a) => a.kind === "sprint_done")?.params).toEqual({ sprint: 1 })
    // a late repeat of the last event does nothing
    await ev(w, "pull_request", "closed", pullPayload(3, "slot-103-work", "sha-3", "Work", { merged: true }))
    expect(w.activity.filter((a) => a.kind === "sprint_done")).toHaveLength(1)
  })

  it("a merge event for a PR that is not the linked one does not close the ticket", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-fix", "a1"))
    await ev(w, "pull_request", "closed", pullPayload(9, "slot-101-fix", "a9", "Work", { merged: true }))
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: 3 })
  })

  it("a PR closed without merge is unlinked and the ticket stays in progress, with no feed line", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-fix", "a1"))
    const before = w.activity.length
    await ev(w, "pull_request", "closed", pullPayload(3, "slot-101-fix", "a1", "Work", { merged: false }))
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: null, head_sha: null })
    expect(w.activity).toHaveLength(before)
  })
})

describe("two sprints in one repository", () => {
  it("events go to the active run with the lower sprint position", async () => {
    const w = world({ runs: [{ id: "sr1" }, { id: "sr2", sprint_id: "s2", sprint_position: 2 }] })
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-x"))
    expect(w.byCode("SLOT-101", "sr1").branch).toBe("slot-101-x")
    expect(w.ticketRuns.size).toBe(3)
    w.sprintRuns.get("sr1")!.completed_at = "2027-01-15T00:00:00Z"
    await ev(w, "push", null, pushPayload("slot-201-x"))
    expect(w.ticketRuns.size).toBe(5)
    expect(w.byCode("SLOT-201", "sr2").branch).toBe("slot-201-x")
  })
})


describe("a project with another ticket prefix", () => {
  const acme = () => world({ runs: [{ sprint_id: "s3", ticket_prefix: "ACME" }] })

  it("push to acme-12-login records the branch of ACME-12; slot-12-x is ignored", async () => {
    const w = acme()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-12-x"))
    expect(w.byCode("ACME-12").branch).toBeNull()
    await ev(w, "push", null, pushPayload("acme-12-login"))
    expect(w.byCode("ACME-12")).toMatchObject({ status: "in_progress", branch: "acme-12-login" })
  })

  it("a PR is linked by its branch and by its title", async () => {
    const w = acme()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(1, "acme-12-login", "sha-1"))
    expect(w.byCode("ACME-12").pr_number).toBe(1)
    await ev(w, "pull_request", "opened", pullPayload(2, "work", "sha-2", "ACME-13 Next"))
    expect(w.byCode("ACME-13").pr_number).toBeNull() // locked until ACME-12 is done
    expect(w.activity.some((a) => a.kind === "pr_not_linked" && a.params.ticket === "ACME-13")).toBe(true)
  })
})
