import { describe, expect, it } from "vitest"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

const runRow = (sprints: unknown) => ({ id: "sr1", user_id: "u1", sprint_id: "s1", repo: "o/r", repo_id: 5, current_day: 1, completed_at: null, sprints })

/** Only `from("sprint_runs").select().eq().maybeSingle()` is used by getSprintRun. */
const fakeDb = (row: unknown) =>
  ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }),
  }) as unknown as Parameters<typeof createSupabaseTicketStore>[0]

describe("getSprintRun", () => {
  it("reads the ticket prefix from the project", async () => {
    const store = createSupabaseTicketStore(fakeDb(runRow({ position: 1, projects: { ticket_prefix: "AB1" } })))
    expect((await store.getSprintRun("sr1"))?.ticket_prefix).toBe("AB1")
  })
  it("fails explicitly when the project or its prefix did not come back", async () => {
    for (const sprints of [{ position: 1 }, { position: 1, projects: null }, { position: 1, projects: { ticket_prefix: null } }]) {
      const store = createSupabaseTicketStore(fakeDb(runRow(sprints)))
      await expect(store.getSprintRun("sr1")).rejects.toThrow("sprint_runs select: missing projects.ticket_prefix")
    }
  })
})
