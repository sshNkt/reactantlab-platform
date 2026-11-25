import { describe, expect, it } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { HEAD, openPull, pullPayload, world, ev } from "./stubs/ticket-world"

/** One repository, two sprint runs: sprint 1 finished, sprint 2 active (SLOT-201 open, SLOT-202 locked). */
async function sprint2World() {
  const w = world({
    runs: [
      { id: "sr1", sprint_id: "s1", sprint_position: 1, completed_at: "2027-01-14T09:00:00Z" },
      { id: "sr2", sprint_id: "s2", sprint_position: 2, completed_at: null },
    ],
  })
  await ensureTicketRuns(w.deps, "sr2")
  // An old PR of sprint 1, still open: branch and title name SLOT-103.
  w.pulls.set(7, openPull(7, { headRef: "slot-103-retry", title: "SLOT-103 retry", headSha: "old" }))
  return w
}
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
    w.pulls.set(7, openPull(7, { headRef: "old-work", title: "SLOT-103 retry", headSha: "old" }))
    await viaWebhook(w, 7)
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
  })

  it("does not stop a PR with the code of the active ticket (branch) from linking", async () => {
    const w = await sprint2World()
    w.pulls.set(8, openPull(8, { headRef: "slot-201-list", title: "List bookings", headSha: HEAD }))
    await viaWebhook(w, 8)
    expect(t201(w)).toMatchObject({ pr_number: 8 })
  })

  it("does not stop a PR with the code of the active ticket (title only) from linking, by webhook and by reconcile", async () => {
    for (const via of ["webhook", "reconcile"] as const) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "my-list", title: "SLOT-201 list bookings", headSha: HEAD }))
      if (via === "webhook") await viaWebhook(w, 8)
      else await viaReconcile(w)
      expect(t201(w).pr_number).toBe(8)
      expect(w.byCode("SLOT-202", "sr2").pr_number).toBeNull()
    }
  })

  it("lets a PR without a code take the only-open rule while the old PR is open (webhook and reconcile)", async () => {
    for (const via of ["webhook", "reconcile"] as const) {
      const w = await sprint2World()
      w.pulls.set(8, openPull(8, { headRef: "fix-something", title: "Fix", headSha: HEAD }))
      if (via === "webhook") await viaWebhook(w, 8)
      else await viaReconcile(w)
      expect(t201(w).pr_number).toBe(8)
    }
  })

  it("still refuses the only-open rule when two PRs without a code are open", async () => {
    const w = await sprint2World()
    for (const n of [8, 9]) w.pulls.set(n, openPull(n, { headRef: `fix-${n}`, title: "Fix", headSha: HEAD }))
    await viaWebhook(w, 8)
    expect(t201(w).pr_number).toBeNull()
  })

  it("an unknown code of the current prefix (SLOT-999) is not taken for the only open PR either", async () => {
    const w = await sprint2World()
    w.pulls.delete(7)
    w.pulls.set(8, openPull(8, { headRef: "slot-999-x", title: "Other", headSha: HEAD }))
    await viaWebhook(w, 8)
    await viaReconcile(w)
    expect(t201(w).pr_number).toBeNull()
  })
})
