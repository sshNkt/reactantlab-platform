import { describe, expect, it, vi } from "vitest"
import { buildWorld, HEAD } from "./stubs/two-users-world"
import { env } from "./stubs/isolation-harness"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

import { decideAi } from "@/lib/reviews/ai-step"
import { sha256Hex } from "@/lib/reviews/hash"
import { loadMemoryBlock } from "@/lib/memory/load"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
import type { ReviewDeps, ReviewRow, ReviewTicket } from "@/lib/reviews/types"

/**
 * RL-39 (S6b): the review worker. A and B have a review with the SAME diff hash. The worker looks for a review to reuse, a paid error and the
 * previous analysis by `ticket_run_id` (the ticket run of the review it works on), so the text of A is never reused for B, and Ana's prompt
 * holds only the user's own memory. The reads by `ticket_run_id` also filter by the user of the review row (RL-50), so a row of A inside B's ticket run is never reused for B;
 * the last control below shows it, and the cases of tests/isolation-guarded-ids.test.ts put the canary on every one of these reads.
 */
const DIFF = "diff --git a/lib/services.ts b/lib/services.ts\n+ filter\n"
const HASH = sha256Hex(DIFF)

function setup() {
  const w = buildWorld()
  env.admin = w.fake
  // every review of both students is about this very diff: the same hash on A's and B's rows
  for (const r of w.fake.tables.reviews) r.diff_hash = HASH
  const calls: Record<string, unknown>[] = []
  const deps = {
    store: createSupabaseReviewStore(w.fake.client as never),
    memory: (userId: string) => loadMemoryBlock("ana", userId),
    callAi: async (params: Record<string, unknown>) => (calls.push(params), { kind: "ok", text: "ANSWER", callId: "call-1", provider: "anthropic" }),
    prompt: {
      build: (input: unknown) => ({ cacheablePrefix: "prefix", system: JSON.stringify(input), messages: [] }),
      parse: () => ({ comment: "FreshComment", rubricScores: { summary: "FreshRubric" } }),
    },
    env: {},
  } as unknown as ReviewDeps
  const pending = (side: "a" | "b"): ReviewRow => ({ ...(w.fake.tables.reviews.find((r) => r.id === (side === "a" ? "aaaaaaaa-0000-4000-8000-000400000002" : "bbbbbbbb-0000-4000-8000-000400000002")) as object) }) as ReviewRow
  const ticket = (side: "a" | "b"): ReviewTicket => ({ id: (side === "a" ? w.A : w.B).tr[1], userId: (side === "a" ? w.A : w.B).user, sprintRunId: (side === "a" ? w.A : w.B).run ?? "", code: "SLOT-102", status: "in_review", prNumber: 8, headSha: HEAD[1], testsResult: null, repo: null, repoId: null })
  return { w, deps, calls, pending, ticket }
}

describe("review worker: same diff hash for A and B", () => {
  it("B's pending review is not filled from A's: the AI is called, the text is fresh, and nothing of A is in the prompt", async () => {
    const { w, deps, calls, pending, ticket } = setup()
    const decision = await decideAi(deps, pending("b"), ticket("b"), { kind: "ok", text: DIFF })
    expect(calls).toHaveLength(1)
    expect(decision.patch.ai_outcome).toBe("ok")
    expect(decision.patch.reused_from).toBeNull()
    expect(decision.comment).toBe("FreshComment")
    const prompt = JSON.stringify(calls[0])
    for (const m of w.markersOf("a")) expect(prompt).not.toContain(m)
    expect(prompt).toContain("userId")
    expect(calls[0].userId).toBe(w.B.user)
    expect(calls[0].ticketRunId).toBe(w.B.tr[1])
  })

  it("the store reads only the rows of the ticket run it is asked about: nothing of A comes back for B's ticket runs", async () => {
    const { w, deps } = setup()
    for (const tr of w.B.tr) {
      const reusable = await deps.store.findReusable(w.B.user, tr, HASH, "none")
      expect(JSON.stringify(reusable)).not.toContain("Alpha")
      expect(await deps.store.findPaidError(w.B.user, tr, HASH, "none")).toBe(false)
      expect(JSON.stringify(await deps.store.findPreviousAnalysis(w.B.user, tr, "none"))).not.toContain("Alpha")
    }
    // B's own finished review at the first ticket is what is found there (positive control)
    expect((await deps.store.findReusable(w.B.user, w.B.tr[0], HASH, "none"))?.comment).toBe("BravoReviewComment")
    // B's third ticket run has no review: nothing, although A's reviews carry the same hash
    expect(await deps.store.findReusable(w.B.user, w.B.tr[2], HASH, "none")).toBeNull()
  })

  it("loadTicket and loadTicketContent answer from the ticket run they are given: B's repo and B's code, nothing of A", async () => {
    const { w, deps } = setup()
    const ticket = await deps.store.loadTicket(w.B.user, w.B.tr[1])
    expect(ticket).toMatchObject({ userId: w.B.user, sprintRunId: w.B.run, code: "SLOT-102" })
    expect(JSON.stringify(ticket)).toContain("org/slotly-bravo")
    for (const m of w.markersOf("a")) expect(JSON.stringify(ticket)).not.toContain(m)
    const content = await deps.store.loadTicketContent(w.B.user, w.B.tr[1])
    expect(content?.code).toBe("SLOT-102")
    expect(content?.reviewNotes).toBe("InternalReviewerNotes")
    // an id that is nobody's answers nothing, not somebody else's run
    expect(await deps.store.loadTicket(w.B.user, "bbbbbbbb-0000-4000-8000-ffffffffffff")).toBeNull()
  })

  it("RL-50: a review of A that sits in B's ticket run is NOT reused for B (the user filter), while the same review owned by B IS (positive control)", async () => {
    const { w, deps, calls, pending, ticket } = setup()
    const stray = w.fake.tables.reviews.find((r) => r.id === w.A.review)
    expect(stray).toBeDefined()
    if (stray) stray.ticket_run_id = w.B.tr[1]
    const refused = await decideAi(deps, pending("b"), ticket("b"), { kind: "ok", text: DIFF })
    expect(calls).toHaveLength(1)
    expect(refused.patch.ai_outcome).toBe("ok")
    expect(refused.comment).toBe("FreshComment")
    // the same row, now B's own: the reuse is found (the test can see a reuse, so the refusal above means something)
    if (stray) stray.user_id = w.B.user
    calls.length = 0
    const reused = await decideAi(deps, pending("b"), ticket("b"), { kind: "ok", text: DIFF })
    expect(calls).toHaveLength(0)
    expect(reused.patch.ai_outcome).toBe("reused")
    expect(reused.comment).toBe("AlphaReviewComment")
  })

  it("the memory in Ana's prompt is the user's own", async () => {
    const w = buildWorld()
    env.admin = w.fake
    // give both an Ana note, to see both sides
    for (const [side, ids] of [["a", w.A], ["b", w.B]] as const) {
      w.fake.tables.memories.push({ id: `${side.repeat(8)}-0000-4000-8000-00070000ffff`, user_id: ids.user, persona_id: "cccccccc-0000-4000-8000-000000000201", kind: "work_on", topic: "anatopic", note: `${side === "a" ? "Alpha" : "Bravo"}AnaNote`, source: "review:x", ticket_run_id: null, updated_at: "2027-01-12T10:00:00.000Z", deleted_at: null })
    }
    const mine = await loadMemoryBlock("ana", w.B.user)
    expect(mine).toContain("BravoAnaNote")
    expect(mine).not.toContain("Alpha")
  })
})
