import { describe, expect, it, vi } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { HEAD, openPull, pullPayload, world, ev } from "./stubs/ticket-world"

/** One repository, two sprint runs: sprint 1 finished, sprint 2 active (SLOT-201 open, SLOT-202 locked). */
async function sprint2World(sprint2CreatedAt: string = "2027-01-11T15:00:00Z") {
  const w = world({
    runs: [
      { id: "sr1", sprint_id: "s1", sprint_position: 1, completed_at: "2027-01-14T09:00:00Z" },
      { id: "sr2", sprint_id: "s2", sprint_position: 2, completed_at: null, created_at: sprint2CreatedAt },
    ],
  })
  await ensureTicketRuns(w.deps, "sr1")
  for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) w.ticketRuns.get(w.byCode(code, "sr1").id)!.status = "done"
  // The finished sprint's ticket run still carries the old PR number.
  w.ticketRuns.get(w.byCode("SLOT-103", "sr1").id)!.pr_number = 7
  w.clock.now += 3_600_000
  await ensureTicketRuns(w.deps, "sr2")
  // An old PR of sprint 1, still open: branch and title name SLOT-103.
  w.pulls.set(7, openPull(7, { headRef: "slot-103-retry", title: "SLOT-103 retry", headSha: "old", createdAt: BEFORE_SPRINT2 }))
  return w
}
/** Created before sprint 2 started (the sprint-2 run starts one hour after the clock origin). */
const BEFORE_SPRINT2 = "2027-01-11T14:30:00Z"
const AFTER_SPRINT2 = "2027-01-11T16:00:00Z"
const t201 = (w: Awaited<ReturnType<typeof sprint2World>>) => w.byCode("SLOT-201", "sr2")

/** The same PR through the webhook and through the reconcile. */
async function viaWebhook(w: Awaited<ReturnType<typeof sprint2World>>, n: number) {
  const pr = w.pulls.get(n)!
  await ev(w, "pull_request", "opened", pullPayload(n, pr.headRef, pr.headSha, pr.title))
}
async function viaReconcile(w: Awaited<ReturnType<typeof sprint2World>>) {
  w.clock.now += 61_000
  await reconcile(w.deps, "u1")
}

describe("two sprint runs in one repository: the PR of the finished sprint", () => {
  it("is ignored by the webhook and does not become the only open PR", async () => {
    const w = await sprint2World()
    await viaWebhook(w, 7)
    expect(t201(w).pr_number).toBeNull()
    expect(t201(w).status).toBe("open")
  })

  it("is ignored by the reconcile", async () => {
    const w = await sprint2World()
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
    expect(t201(w).status).toBe("open")
  })

  it("is ignored when only the title names the old ticket", async () => {
    const w = await sprint2World()
    w.pulls.set(7, openPull(7, { headRef: "old-work", title: "SLOT-103 retry", headSha: "old", createdAt: BEFORE_SPRINT2 }))
    await viaWebhook(w, 7)
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
  })

  it("does not stop a PR with the code of the active ticket (branch) from linking", async () => {
    const w = await sprint2World()
    w.pulls.set(8, openPull(8, { headRef: "slot-201-list", title: "List bookings", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    expect(t201(w)).toMatchObject({ pr_number: 8 })
  })

  it("does not stop a PR with the code of the active ticket (title only) from linking, by webhook and by reconcile", async () => {
    for (const via of ["webhook", "reconcile"] as const) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "my-list", title: "SLOT-201 list bookings", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
      if (via === "webhook") await viaWebhook(w, 8)
      else await viaReconcile(w)
      expect(t201(w).pr_number).toBe(8)
      expect(w.byCode("SLOT-202", "sr2").pr_number).toBeNull()
    }
  })

  it("lets a PR without a code take the only-open rule while the old PR is open (webhook and reconcile)", async () => {
    for (const via of ["webhook", "reconcile"] as const) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "fix-something", title: "Fix", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
      if (via === "webhook") await viaWebhook(w, 8)
      else await viaReconcile(w)
      expect(t201(w).pr_number).toBe(8)
    }
  })

  it("still refuses the only-open rule when two PRs without a code are open", async () => {
    const w = await sprint2World()
    for (const n of [8, 9]) w.pulls.set(n, openPull(n, { headRef: `fix-${n}`, title: "Fix", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    expect(t201(w).pr_number).toBeNull()
  })

  it("an unknown code of the current prefix (SLOT-999) is not taken for the only open PR either", async () => {
    const w = await sprint2World()
    w.pulls.delete(7)
    w.pulls.set(8, openPull(8, { headRef: "slot-999-x", title: "Other", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
  })

  it("a branch with another code decides: slot-103-x with SLOT-201 in the title is not linked (webhook and reconcile)", async () => {
    for (const via of ["webhook", "reconcile"] as const) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "slot-103-x", title: "SLOT-201 list bookings", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
      if (via === "webhook") await viaWebhook(w, 8)
      else await viaReconcile(w)
      expect(t201(w).pr_number).toBeNull()
    }
  })

  it("inside a sprint the branch still wins over a title with another ticket", async () => {
    const w = await sprint2World()
    w.pulls.set(8, openPull(8, { headRef: "slot-201-x", title: "SLOT-202 something", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    expect(t201(w).pr_number).toBe(8)
  })
})

describe("events of the old PR while sprint 2 is active", () => {
  const untouched = (w: Awaited<ReturnType<typeof sprint2World>>) => {
    expect(t201(w)).toMatchObject({ pr_number: null, status: "open", attempts: 0, merged_pr_number: null })
    expect(w.byCode("SLOT-103", "sr1")).toMatchObject({ pr_number: 7, status: "done" })
    expect(w.activity.filter((a) => a.kind === "merged_unpassed" || a.kind === "pr_opened" || a.kind === "merged")).toEqual([])
    expect(w.sprintRuns.get("sr2")!.current_day).toBe(1)
  }
  const send = (w: Awaited<ReturnType<typeof sprint2World>>, action: string) => {
    const pr = w.pulls.get(7)!
    return ev(w, "pull_request", action, pullPayload(7, pr.headRef, pr.headSha, pr.title))
  }

  it("closed + merged changes nothing in sprint 2", async () => {
    const w = await sprint2World()
    w.pulls.set(7, openPull(7, { headRef: "slot-103-retry", title: "SLOT-103 retry", headSha: "old", createdAt: BEFORE_SPRINT2, state: "closed", merged: true, mergedAt: "2027-01-11T15:00:00Z" }))
    await send(w, "closed")
    untouched(w)
  })

  it("synchronize changes nothing in sprint 2", async () => {
    const w = await sprint2World()
    w.pulls.set(7, openPull(7, { headRef: "slot-103-retry", title: "SLOT-103 retry", headSha: "newer", createdAt: BEFORE_SPRINT2 }))
    await send(w, "synchronize")
    untouched(w)
  })

  it("closed without a merge changes nothing in sprint 2", async () => {
    const w = await sprint2World()
    w.pulls.set(7, openPull(7, { headRef: "slot-103-retry", title: "SLOT-103 retry", headSha: "old", createdAt: BEFORE_SPRINT2, state: "closed" }))
    await send(w, "closed")
    untouched(w)
  })
})

describe("only-open counts the PRs created in this sprint run", () => {
  const oldNoCode = (w: Awaited<ReturnType<typeof sprint2World>>) =>
    w.pulls.set(7, openPull(7, { headRef: "feature", title: "Fix", headSha: "old", createdAt: BEFORE_SPRINT2 }))

  it("an open PR without a code created before sprint 2 does not go to SLOT-201 (synchronize and reconcile)", async () => {
    const w = await sprint2World()
    oldNoCode(w)
    await ev(w, "pull_request", "synchronize", pullPayload(7, "feature", "old", "Fix"))
    expect(t201(w).pr_number).toBeNull()
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
  })

  it("a new PR without a code is taken even while the old one is open", async () => {
    const w = await sprint2World()
    oldNoCode(w)
    w.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    expect(t201(w).pr_number).toBe(8)
  })

  it("a PR with an unknown or invalid created_at is not counted", async () => {
    for (const createdAt of [null, "not-a-date"]) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt }))
      await viaWebhook(w, 8)
      expect(t201(w).pr_number).toBeNull()
    }
  })
})

describe("a PR that is linked already", () => {
  /** SLOT-201 linked to PR 8 (a new PR without a code, only-open). */
  async function linked() {
    const w = await sprint2World()
    w.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 8)
    expect(t201(w).pr_number).toBe(8)
    return w
  }
  const rename = (w: Awaited<ReturnType<typeof sprint2World>>, over: { title?: string; headRef?: string }) =>
    w.pulls.set(8, { ...w.pulls.get(8)!, ...over, updatedAt: "auto" })

  for (const via of ["webhook", "reconcile"] as const) {
    const run = async (w: Awaited<ReturnType<typeof sprint2World>>) => {
      if (via === "webhook") {
        const pr = w.pulls.get(8)!
        await ev(w, "pull_request", "edited", pullPayload(8, pr.headRef, pr.headSha, pr.title))
      } else await viaReconcile(w)
    }

    it(`${via}: renamed to the code of the finished sprint, the link is removed`, async () => {
      const w = await linked()
      rename(w, { title: "SLOT-103 retry" })
      await run(w)
      expect(t201(w)).toMatchObject({ pr_number: null, status: "in_progress" })
    })

    it(`${via}: a branch with the code of the finished sprint removes the link as well`, async () => {
      const w = await linked()
      rename(w, { headRef: "slot-103-x" })
      await run(w)
      expect(t201(w).pr_number).toBeNull()
    })

    it(`${via}: renamed to another ticket of this sprint, it stays linked as before`, async () => {
      const w = await linked()
      rename(w, { title: "SLOT-202 something" })
      await run(w)
      expect(t201(w).pr_number).toBe(8)
    })

    it(`${via}: an open PR of a done ticket is not touched`, async () => {
      const w = await linked()
      const row = w.ticketRuns.get(t201(w).id)!
      row.status = "done"
      rename(w, { title: "SLOT-103 retry" })
      // The `status !== "done"` check in lib/tickets/link.ts is proven by the webhook variant (the unlinkPr spy); the reconcile variant never reaches it,
      // because reconcile does not re-read done tickets (lib/tickets/reconcile.ts:40). The stub store also refuses to unlink a done ticket.
      const unlink = vi.spyOn(w.deps.store, "unlinkPr")
      await run(w)
      expect(unlink).not.toHaveBeenCalled()
      expect(t201(w)).toMatchObject({ pr_number: 8, status: "done" })
    })
  }
})

describe("only-open and the start of the run", () => {
  it("works from the run start even if no ticket has started_at (old PR out, new PR in, a code still links)", async () => {
    const w = await sprint2World()
    for (const t of w.ticketRuns.values()) if (t.sprint_run_id === "sr2") t.started_at = null
    w.pulls.set(7, openPull(7, { headRef: "feature", title: "Fix", headSha: "old", createdAt: BEFORE_SPRINT2 }))
    await viaWebhook(w, 7)
    expect(t201(w).pr_number).toBeNull()
    w.pulls.set(9, openPull(9, { headRef: "slot-201-x", title: "List", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
    await viaWebhook(w, 9)
    expect(t201(w).pr_number).toBe(9)
  })

  it("without a known start of the run only-open is skipped, a code still links", async () => {
    for (const createdAt of ["", "not-a-date"]) {
      const w = await sprint2World(createdAt)
      w.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
      await viaWebhook(w, 8)
      await viaReconcile(w)
      expect(t201(w).pr_number).toBeNull()
      w.pulls.set(9, openPull(9, { headRef: "slot-201-x", title: "List", headSha: HEAD, createdAt: AFTER_SPRINT2 }))
      await viaWebhook(w, 9)
      expect(t201(w).pr_number).toBe(9)
    }
  })

  it("boundary: created in the very second of the start passes (milliseconds are rounded down), a second earlier does not", async () => {
    const start = "2027-01-11T15:00:00.700Z"
    const same = await sprint2World(start)
    same.pulls.delete(7)
    same.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt: "2027-01-11T15:00:00Z" }))
    await viaWebhook(same, 8)
    expect(t201(same).pr_number).toBe(8)

    const earlier = await sprint2World(start)
    earlier.pulls.delete(7)
    earlier.pulls.set(8, openPull(8, { headRef: "my-work", title: "Work", headSha: HEAD, createdAt: "2027-01-11T14:59:59Z" }))
    await viaWebhook(earlier, 8)
    expect(t201(earlier).pr_number).toBeNull()
  })
})
