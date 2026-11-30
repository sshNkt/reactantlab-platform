import { describe, expect, it, vi } from "vitest"

// RL-31: the route must await connection() before anything reads env (the store needs SUPABASE_SECRET_KEY),
// otherwise `next build` prerenders the handler without env and fails.
const order: string[] = []

vi.mock("next/server", () => ({
  connection: async () => {
    order.push("connection")
  },
}))
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }))
vi.mock("@/lib/dashboard/ticket-status-store", () => ({
  createTicketStatusStore: () => {
    order.push("store")
    return {}
  },
}))
vi.mock("@/lib/dashboard/ticket-status-handler", () => ({
  handleTicketStatus: async () => new Response(null, { status: 204 }),
}))

describe("GET /api/ticket-status", () => {
  it("awaits connection() before creating the store", async () => {
    const { GET } = await import("@/app/api/ticket-status/route")
    await GET(new Request("http://localhost/api/ticket-status"))
    expect(order).toEqual(["connection", "store"])
  })
})
