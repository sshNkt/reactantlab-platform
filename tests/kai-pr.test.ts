import { afterEach, describe, expect, it, vi } from "vitest"
import { dashboardCopy } from "@/lib/copy"
import { GithubRateLimitError } from "@/lib/tickets/errors"
import { ensureKaiPull, ensureKaiPulls } from "@/lib/tickets/kai-pr"
import { loadLoop } from "@/lib/tickets/loop"
import { reconcile } from "@/lib/tickets/reconcile"
import { BOT_AUTHOR, BOT_EMAIL, fakeKai, KAI_FILES, MAIN_SHA } from "./stubs/kai"
import { evMirrored, ev, openPull, pullPayload, pushPayload, passReport, world } from "./stubs/ticket-world"

const BRANCH = "kai/cancel-booking"
type World = ReturnType<typeof world>

/** Sprint 2 of the student: SLOT-201 open, SLOT-202 (code_review, Kai's branch) locked. */
async function sprint2() {
  const w = world({ runs: [{ id: "sr1", sprint_id: "s2", sprint_position: 2 }] })
  w.clock.step = 1 // RL-25: records of one branch need distinct observation times
  await w.start()
  const k = fakeKai(w)
  const deps = { ...w.deps, kai: k.deps }
  return { w, k, deps, wk: { ...w, deps } }
}

/** SLOT-201 passes and is merged through the events: that opens SLOT-202. */
async function mergeFirst(wk: { deps: World["deps"]; pulls: World["pulls"]; byCode: World["byCode"]; ticketRuns: World["ticketRuns"] }) {
  await evMirrored(wk, "pull_request", "opened", pullPayload(5, "slot-201-work", "sha-5"))
  passReport(wk, "SLOT-201", "sha-5", 905)
  await evMirrored(wk, "pull_request", "closed", pullPayload(5, "slot-201-work", "sha-5", "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
}

afterEach(() => vi.restoreAllMocks())

describe("ensureKaiPull: creation", () => {
  it("merging SLOT-201 opens SLOT-202 and Kai opens his PR: blobs, tree on main, commit by Kai, branch, PR, linked", async () => {
    const { w, k, wk } = await sprint2()
    await mergeFirst(wk)
    expect(w.byCode("SLOT-201").status).toBe("done")

    expect(k.calls.filter((c) => c === "createBlob")).toHaveLength(KAI_FILES.length)
    expect(k.trees).toEqual([{ base: `tree-of-${MAIN_SHA}`, entries: KAI_FILES.map((f, i) => ({ path: f.path, sha: `blob-${i + 1}` })) }])
    expect(k.commits).toEqual([{ message: "feat: cancel booking from booking page", tree: "tree-new", parent: MAIN_SHA, author: { name: "Kai", email: BOT_EMAIL }, date: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) }])
    expect(k.created).toEqual([
      {
        title: "SLOT-202: Cancel a booking from its page",
        body: [
          "Adds booking cancellation: a Cancel button on the booking page (`/my-bookings/{id}`) and `POST /api/bookings/{id}/cancel`.",
          "I checked it by hand: after the click the booking shows Cancelled.",
          "Can you review it and push your fixes straight to this branch?",
        ].join("\n"),
        head: BRANCH,
        base: "main",
      },
    ])
    // the order of the Git Data API: blobs -> tree -> commit -> ref -> PR
    const order = k.calls.filter((c) => ["createBlob", "createTree", "createCommit", "createBranch", "createPull"].includes(c))
    expect(order).toEqual(["createBlob", "createBlob", "createBlob", "createBlob", "createTree", "createCommit", "createBranch", "createPull"])

    const t = w.byCode("SLOT-202")
    expect(t.pr_number).toBe(50)
    expect(t.status).toBe("in_progress")
    expect(t.branch).toBe(BRANCH)
    expect(t.branch_pushed_at).not.toBeNull() // Branch: Kai's PR
    expect(t.pushed_at).toBeNull() // Push: the student's first push
    expect(t.branch_heads[BRANCH]).toBe("c0".repeat(20))
    const kai = w.activity.filter((a) => a.kind === "kai_pr_opened")
    expect(kai).toHaveLength(1)
    expect(kai[0].params).toEqual({ pr: 50, ticket: "SLOT-202" })
    expect(w.activity.some((a) => a.kind === "pr_opened" && a.params.pr === 50)).toBe(false)
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
  })

  it("is repeated by the reconcile and by later events without creating anything again", async () => {
    const { w, k, wk } = await sprint2()
    await mergeFirst(wk)
    const calls = k.calls.length
    w.clock.now += 61_000
    await reconcile(wk.deps, "u1")
    await evMirrored(wk, "pull_request", "opened", pullPayload(50, BRANCH, w.pulls.get(50)!.headSha, w.pulls.get(50)!.title))
    expect(k.created).toHaveLength(1)
    expect(k.commits).toHaveLength(1)
    expect(k.calls.length).toBe(calls) // the ticket has its PR: Kai is not asked again
    expect(w.activity.filter((a) => a.kind === "kai_pr_opened")).toHaveLength(1)
    expect(w.byCode("SLOT-202").pushed_at).toBeNull() // Kai's commit is not a push of the student
  })

  it("the reconcile alone opens the PR (the webhook was lost) and does not count Kai's commit as a push", async () => {
    const { w, k, deps } = await sprint2()
    const t201 = w.ticketRuns.get(w.byCode("SLOT-201").id)!
    t201.status = "done"
    await w.store.settleSprint("sr1")
    expect(w.byCode("SLOT-202").status).toBe("open")
    w.clock.now += 61_000
    await reconcile(deps, "u1")
    expect(k.created).toHaveLength(1)
    expect(w.byCode("SLOT-202").pr_number).toBe(50)
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
  })
})

describe("ensureKaiPull: what already exists", () => {
  async function opened() {
    const s = await sprint2()
    s.w.ticketRuns.get(s.w.byCode("SLOT-201").id)!.status = "done"
    await s.w.store.settleSprint("sr1")
    const loop = (await loadLoop(s.deps, (await s.w.store.getSprintRun("sr1"))!))!
    return { ...s, loop, ticket: s.w.byCode("SLOT-202") }
  }

  it("the branch exists and the PR exists: nothing is created, the PR is linked", async () => {
    const { w, k, deps, loop, ticket } = await opened()
    w.branches.set(BRANCH, 1)
    w.pulls.set(9, openPull(9, { headRef: BRANCH, title: "SLOT-202: Cancel a booking from its page", author: BOT_AUTHOR }))
    expect(await ensureKaiPull(deps, loop, ticket)).toBe("existing")
    expect(k.calls).not.toContain("createBlob")
    expect(k.calls).not.toContain("createBranch")
    expect(k.calls).not.toContain("createPull")
    expect(w.byCode("SLOT-202").pr_number).toBe(9)
  })

  it("the branch exists, the PR does not: only the PR is opened (the branch is not rewritten)", async () => {
    const { w, k, deps, loop, ticket } = await opened()
    w.branches.set(BRANCH, 2)
    expect(await ensureKaiPull(deps, loop, ticket)).toBe("created")
    expect(k.calls).not.toContain("createCommit")
    expect(k.created).toHaveLength(1)
    expect(w.byCode("SLOT-202").pr_number).toBe(50)
  })

  it("a closed PR of the branch is reused, not replaced by a second one", async () => {
    const { w, k, deps, loop, ticket } = await opened()
    w.branches.set(BRANCH, 1)
    w.pulls.set(9, openPull(9, { headRef: BRANCH, state: "closed", author: BOT_AUTHOR }))
    expect(await ensureKaiPull(deps, loop, ticket)).toBe("closed")
    expect(k.created).toHaveLength(0)
    expect(w.byCode("SLOT-202").pr_number).toBeNull()
  })

  it("does nothing for a ticket that is not code_review, is locked, or has a PR; and without Kai's dependencies", async () => {
    const { w, k, deps, loop } = await opened()
    expect(await ensureKaiPull(deps, loop, w.byCode("SLOT-201"))).toBe("skipped")
    expect(await ensureKaiPull({ ...deps, kai: undefined }, loop, w.byCode("SLOT-202"))).toBe("skipped")
    expect(await ensureKaiPull(deps, loop, { ...w.byCode("SLOT-202"), pr_number: 3 })).toBe("skipped")
    expect(await ensureKaiPull(deps, loop, { ...w.byCode("SLOT-202"), status: "locked" })).toBe("skipped")
    expect(k.calls).toHaveLength(0)
  })
})

describe("ensureKaiPull: errors", () => {
  it("a failed step is thrown by ensureKaiPull and only logged by ensureKaiPulls (code and status, no message)", async () => {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    k.fail.at = "createCommit"
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toThrow()
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    await expect(ensureKaiPulls(deps, loop)).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledTimes(1)
    // the code and status, then a safe description: URLs, Bearer values and tokens are cut out
    expect(String(log.mock.calls[0][0])).toBe('[tickets] kai pr SLOT-202 failed github_http status=500 name=Error message="boom at <url> with Bearer <redacted> and <redacted>"')
    expect(String(log.mock.calls[0])).not.toMatch(/abc123|abc\.def|ghs_|api\.github/)
    expect(k.created).toHaveLength(0)
    expect(w.byCode("SLOT-202").pr_number).toBeNull()
    // the next round finishes the job
    k.fail.at = null
    await ensureKaiPulls(deps, loop)
    expect(w.byCode("SLOT-202").pr_number).toBe(50)
  })

  it("the rate limit stops the round", async () => {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    vi.mocked(k.github.getBranchSha).mockRejectedValueOnce(new GithubRateLimitError(429, 60))
    await expect(ensureKaiPulls(deps, loop)).rejects.toBeInstanceOf(GithubRateLimitError)
  })
})

describe("ensureKaiPull: recovery of the recorded head", () => {
  async function ready() {
    const s = await sprint2()
    s.w.ticketRuns.get(s.w.byCode("SLOT-201").id)!.status = "done"
    await s.w.store.settleSprint("sr1")
    const loop = (await loadLoop(s.deps, (await s.w.store.getSprintRun("sr1"))!))!
    return { ...s, loop }
  }

  it("createBranch fails but the branch is there (someone else's head): its actual head is recorded, the error goes up", async () => {
    const { w, k, deps, loop } = await ready()
    vi.mocked(k.github.createBranch).mockImplementationOnce(async (_repo, branch) => {
      w.branches.set(branch, 1)
      w.branchShas.set(branch, "e5".repeat(20))
      throw Object.assign(new Error("Server Error"), { status: 502 })
    })
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toMatchObject({ status: 502 })
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).toBe("e5".repeat(20))
  })

  it("the re-read after createBranch fails (rate limit): one more read records the real head, the rate limit is rethrown", async () => {
    const { w, k, deps, loop } = await ready()
    const original = vi.mocked(k.github.getBranchSha).getMockImplementation()!
    let created = false
    vi.mocked(k.github.createBranch).mockImplementationOnce(async (_repo, branch) => {
      w.branches.set(branch, 1)
      w.branchShas.set(branch, "d4".repeat(20))
      created = true
      return "created" as const
    })
    let failed = false
    vi.mocked(k.github.getBranchSha).mockImplementation(async (...args) => {
      if (created && !failed && args[1] === BRANCH) {
        failed = true
        throw new GithubRateLimitError(429, 60) // the first re-read after createBranch
      }
      return original(...args)
    })
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toBeInstanceOf(GithubRateLimitError)
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).toBe("d4".repeat(20))
  })

  it("createBranch fails and there is no branch: the record is left as it is and the original error goes up", async () => {
    const { w, k, deps, loop } = await ready()
    k.fail.at = "createBranch"
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toMatchObject({ status: 500 })
    expect(w.branches.has(BRANCH)).toBe(false)
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).toBe("c0".repeat(20))
  })
})

describe("ensureKaiPull: races", () => {
  it("a second run finds the ref, then gets 422 on the PR that the first one just opened: one PR, no error", async () => {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    w.branches.set(BRANCH, 1)
    // the PR appears between the lookup and the creation
    vi.mocked(k.github.createPull).mockImplementationOnce(async () => {
      w.pulls.set(60, openPull(60, { headRef: BRANCH, title: "SLOT-202: Cancel a booking from its page", author: BOT_AUTHOR }))
      throw Object.assign(new Error("Validation Failed"), { status: 422 })
    })
    expect(await ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).toBe("existing")
    expect(w.byCode("SLOT-202").pr_number).toBe(60)
    expect([...w.pulls.values()].filter((p) => p.headRef === BRANCH)).toHaveLength(1)
  })

  it("a 422 without any PR to be found is an error", async () => {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    w.branches.set(BRANCH, 1)
    vi.mocked(k.github.createPull).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 422 }))
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toMatchObject({ status: 422 })
  })

  it("Kai's head is recorded before the branch exists, so a scan in between cannot count his commit", async () => {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    let recordedWhenCreated: string | undefined
    const original = k.github.createBranch
    vi.mocked(k.github.createBranch).mockImplementationOnce(async (...args) => {
      recordedWhenCreated = w.byCode("SLOT-202").branch_heads[BRANCH]
      return original(...args)
    })
    await ensureKaiPull(deps, loop, w.byCode("SLOT-202"))
    expect(recordedWhenCreated).toBe("c0".repeat(20))
  })

  async function opened2() {
    const { w, k, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    const loop = (await loadLoop(deps, (await w.store.getSprintRun("sr1"))!))!
    return { w, k, deps, loop }
  }

  it("two concurrent attempts with different commit shas: branch_heads is the sha the branch points at, the reconcile counts no push", async () => {
    const { w, k, deps, loop } = await opened2()
    let n = 0
    vi.mocked(k.github.createCommit).mockImplementation(async () => `${(++n).toString(16)}f`.repeat(20).slice(0, 40))
    vi.mocked(k.github.createBranch).mockImplementation(async (_r, branch, sha) => {
      if (w.branchShas.has(branch)) return "exists" as const
      w.branches.set(branch, 1)
      w.branchShas.set(branch, sha)
      return "created" as const
    })
    const ticket = w.byCode("SLOT-202")
    await Promise.all([ensureKaiPull(deps, loop, ticket), ensureKaiPull(deps, loop, ticket)])
    expect(k.github.createCommit).toHaveBeenCalledTimes(2)
    expect(new Set(vi.mocked(k.github.createBranch).mock.calls.map((c) => c[2])).size).toBe(2)
    const head = w.branchShas.get(BRANCH)!
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).toBe(head)
    w.clock.now += 61_000
    await reconcile(deps, "u1")
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
  })

  it("the commit gets a fixed date (started_at rounded down to the second), the same inputs on every attempt, files sorted by path", async () => {
    const { w, k, deps, loop } = await opened2()
    const row = w.ticketRuns.get(w.byCode("SLOT-202").id)!
    row.started_at = "2027-01-11T09:30:15.987Z"
    await ensureKaiPull(deps, loop, w.byCode("SLOT-202"))
    w.branchShas.clear()
    w.branches.clear()
    await ensureKaiPull(deps, loop, { ...w.byCode("SLOT-202"), pr_number: null })
    expect(k.commits).toHaveLength(2)
    expect(k.commits[0].date).toBe("2027-01-11T09:30:15Z")
    expect(k.commits[1]).toEqual(k.commits[0])
    expect(k.trees[1].entries.map((e) => e.path)).toEqual(k.trees[0].entries.map((e) => e.path))
    const paths = k.trees[0].entries.map((e) => e.path)
    expect(paths).toEqual([...paths].sort())
  })

  it("no started_at: an error, no commit", async () => {
    const { w, k, deps, loop } = await opened2()
    w.ticketRuns.get(w.byCode("SLOT-202").id)!.started_at = null
    await expect(ensureKaiPull(deps, loop, w.byCode("SLOT-202"))).rejects.toThrow("started_at")
    expect(k.calls).not.toContain("createCommit")
    expect(k.calls).not.toContain("createBranch")
  })
})

describe("push of Kai's branch", () => {
  async function withPr() {
    const s = await sprint2()
    await mergeFirst(s.wk)
    return s
  }
  const push = (sender: Record<string, unknown>, after = "d1".repeat(20)) => pushPayload(BRANCH, { sender, after })
  const ours = { type: "Bot", id: BOT_AUTHOR.id, login: BOT_AUTHOR.login }

  it("a push by the App (Kai creating the branch) is not a push: no step, no feed line; the head is remembered", async () => {
    const { w, deps } = await withPr()
    // RL-25: the head that is recorded is what GitHub says at the read (get a branch), not the sha of the payload.
    w.branchShas.set(BRANCH, "d1".repeat(20))
    await ev({ deps }, "push", null, push(ours))
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).toBe("d1".repeat(20))
  })

  it("race: the App's event says D1 but the student has pushed over it (the head is another sha): no head is written and the reconcile counts the Push", async () => {
    const { w, deps } = await withPr()
    w.branches.set(BRANCH, 1)
    w.branchShas.set(BRANCH, "e2".repeat(20))
    const headsBefore = { ...w.byCode("SLOT-202").branch_heads }
    await ev({ deps }, "push", null, push(ours, "d1".repeat(20)))
    // The record of the branch is exactly what it was: neither the sha of the payload nor the sha GitHub says now is written.
    expect(w.byCode("SLOT-202").branch_heads).toEqual(headsBefore)
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).not.toBe("d1".repeat(20))
    expect(w.byCode("SLOT-202").branch_heads[BRANCH]).not.toBe("e2".repeat(20))
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    w.clock.now += 61_000
    await reconcile({ ...deps, kai: undefined }, "u1")
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
  })

  it("the first push of the student counts as Push and writes the feed line; Branch stays the time of Kai's PR", async () => {
    const { w, deps } = await withPr()
    const branchAt = w.byCode("SLOT-202").branch_pushed_at
    w.clock.now += 60_000
    await ev({ deps }, "push", null, push({ type: "User", login: "student" }))
    const t = w.byCode("SLOT-202")
    expect(t.pushed_at).not.toBeNull()
    expect(t.branch_pushed_at).toBe(branchAt)
    expect(w.activity.filter((a) => a.kind === "branch_pushed").map((a) => a.params)).toEqual([{ ticket: "SLOT-202", branch: BRANCH }])
  })

  it("the head recorded for the branch (Kai's commit) is not a push, whoever the sender is or whether the bot is known", async () => {
    const { w, deps } = await withPr()
    const kaiHead = w.byCode("SLOT-202").branch_heads[BRANCH]
    const broken = { ...deps, kai: { ...deps.kai!, bot: async () => { throw new Error("down") } } }
    vi.spyOn(console, "error").mockImplementation(() => {})
    await ev({ deps: broken }, "push", null, push({ type: "User", login: "student" }, kaiHead))
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
  })

  it("the reconcile does not count the recorded head either, and counts a newer one", async () => {
    const { w, deps } = await withPr()
    w.branches.set(BRANCH, 1)
    w.branchShas.set(BRANCH, w.byCode("SLOT-202").branch_heads[BRANCH])
    w.clock.now += 61_000
    await reconcile({ ...deps, kai: undefined }, "u1")
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    w.branchShas.set(BRANCH, "e2".repeat(20))
    w.clock.now += 61_000
    await reconcile({ ...deps, kai: undefined }, "u1")
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
  })

  it("a push by another bot is a push of the ticket as before (only OUR App is skipped)", async () => {
    const { w, deps } = await withPr()
    await ev({ deps }, "push", null, push({ type: "Bot", id: 49699333, login: "dependabot[bot]" }))
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
  })

  it("when the bot cannot be determined the push counts as the student's and the failure is logged without details", async () => {
    const { w, deps } = await withPr()
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const broken = { ...deps, kai: { ...deps.kai!, bot: async () => { throw Object.assign(new Error("token-xyz"), { status: 502 }) } } }
    await ev({ deps: broken }, "push", null, push(ours))
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
    expect(String(log.mock.calls[0])).toBe('[tickets] kai bot unknown github_http status=502 name=Error message="token-xyz"')
  })

  it("a push to a branch of a template ticket by a Bot is still a push (only code_review is special)", async () => {
    const { w, deps } = await sprint2()
    await ev({ deps }, "push", null, pushPayload("slot-201-work", { sender: { type: "Bot" } }))
    expect(w.byCode("SLOT-201").pushed_at).not.toBeNull()
  })
})

describe("binding by branch_name", () => {
  it("a PR from Kai's branch is bound to SLOT-202 even when the title has no code", async () => {
    const { w, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    await evMirrored({ deps, pulls: w.pulls }, "pull_request", "opened", pullPayload(7, BRANCH, "sha-7", "Cancel a booking"))
    expect(w.byCode("SLOT-202").pr_number).toBe(7)
    expect(w.activity.some((a) => a.kind === "pr_opened" && a.params.pr === 7)).toBe(true) // a student's PR: an ordinary line
  })

  it("the same branch name in a sprint without such a ticket binds nothing", async () => {
    const w = world()
    await w.start()
    w.pulls.set(8, openPull(8, { headRef: "other-work", title: "Other" })) // two open PRs: the only-open rule does not apply
    await evMirrored(w, "pull_request", "opened", pullPayload(7, BRANCH, "sha-7", "Cancel a booking"))
    expect(w.ticketRuns.size).toBe(3)
    expect([...w.ticketRuns.values()].every((t) => t.pr_number === null)).toBe(true)
  })

  it("the reconcile finds the PR of Kai's branch by the exact name", async () => {
    const { w, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    w.pulls.set(7, openPull(7, { headRef: BRANCH, title: "Cancel a booking", headSha: "sha-7" }))
    w.clock.now += 61_000
    await reconcile({ ...deps, kai: undefined }, "u1")
    expect(w.byCode("SLOT-202").pr_number).toBe(7)
  })

  it("the reconcile counts a push to Kai's branch by the name (not Kai's own commit)", async () => {
    const { w, deps } = await sprint2()
    w.ticketRuns.get(w.byCode("SLOT-201").id)!.status = "done"
    await w.store.settleSprint("sr1")
    w.branches.set(BRANCH, 2)
    w.clock.now += 61_000
    await reconcile({ ...deps, kai: undefined }, "u1")
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
  })
})

describe("copy", () => {
  it("the texts of Kai's PR are the approved ones", () => {
    expect(dashboardCopy.kaiPr.title("SLOT-202")).toBe("SLOT-202: Cancel a booking from its page")
    expect(dashboardCopy.kaiPr.body).toHaveLength(3)
  })
})
