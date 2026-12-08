import { afterEach, describe, expect, it, vi } from "vitest"
import { DbError } from "@/lib/tickets/errors"

// One module per site: a gone user is skipped with no error line, a live user keeps the old error line.
const gone = vi.hoisted(() => ({ value: true }))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: gone.value ? null : { id: "u", user_id: "u", deletion_started_at: null }, error: null }),
        }),
      }),
    }),
  }),
}))

import { ensureStandupsSafe } from "@/lib/tickets/standups"
import { recordBlockSafe } from "@/lib/tickets/record-block"
import { startNextSprint } from "@/lib/retro/start-sprint"
import { recordApprovedSafely } from "@/lib/reviews/target"
import { createReviewHooks } from "@/lib/reviews/on-grade"

const fk = () => new DbError("x", "fk", "23503")

function spies() {
  return { error: vi.spyOn(console, "error").mockImplementation(() => undefined), info: vi.spyOn(console, "info").mockImplementation(() => undefined) }
}
afterEach(() => vi.restoreAllMocks())

describe.each([
  ["gone user: no error line, one info line", true],
  ["live user: the old error line stays", false],
])("quiet skip at the write sites (%s)", (_name, isGone) => {
  const check = (s: ReturnType<typeof spies>) => {
    if (isGone) {
      expect(s.error).not.toHaveBeenCalled()
      expect(s.info).toHaveBeenCalled()
    } else {
      expect(s.error).toHaveBeenCalled()
    }
  }

  it("standups", async () => {
    gone.value = isGone
    const s = spies()
    await ensureStandupsSafe({ standups: { listPending: async () => { throw fk() } } as never }, "run1")
    check(s)
  })

  it("ticket_blocks", async () => {
    gone.value = isGone
    const s = spies()
    const store = { recordBlock: async () => { throw fk() } }
    await recordBlockSafe(store as never, { id: "t" }, "u", { block_reason: "secret_in_code", pr_number: 1, head_sha: "a" } as never)
    check(s)
  })

  it("retro: work on next before the sprint starts", async () => {
    gone.value = isGone
    const s = spies()
    await startNextSprint({ hasRevokedAccess: async () => false, saveWorkOnNext: async () => { throw fk() }, startNext: async () => ({ ok: false }) as never, ensureTicketRuns: async () => undefined }, "u")
    check(s)
  })

  it("review feed line", async () => {
    gone.value = isGone
    const s = spies()
    await recordApprovedSafely({ store: { recordApproved: async () => { throw fk() } } } as never, { userId: "u" } as never, "sha")
    check(s)
  })

  it("review record hook", async () => {
    gone.value = isGone
    const s = spies()
    const store = new Proxy({}, { get: () => async () => { throw fk() } })
    const result = { head_sha: "a", status: "passed", block_reason: null, run: { id: 1, attempt: 1 } }
    await createReviewHooks({ store: store as never }).onGradeCounted({ ticket: { id: "t", type: "feature" } as never, userId: "u", result: result as never })
    check(s)
  })
})
