import { describe, expect, it } from "vitest"
import { FakeSupabase, type Tables } from "./stubs/fake-supabase"

// RL-39: the fake must behave like PostgREST where the isolation tests depend on it; each case below is a point of that contract.
const world = (): { fake: FakeSupabase; db: FakeSupabase["client"] } => {
  const t: Tables = {
    users: [{ id: "u1", deletion_started_at: null }, { id: "u2", deletion_started_at: "t" }],
    ticket_runs: [
      { id: "r1", user_id: "u1", ticket_id: "t1", status: "open", branch: null },
      { id: "r2", user_id: "u1", ticket_id: "t2", status: "done", branch: "x" },
      { id: "r3", user_id: "u2", ticket_id: "t1", status: "open", branch: "y" },
    ],
    tickets: [{ id: "t1", code: "SLOT-101" }, { id: "t2", code: "SLOT-102" }],
    activity: [{ id: "a1", user_id: "u1", memory_id: null }, { id: "a2", user_id: "u1", memory_id: "m1" }, { id: "a3", user_id: "u2", memory_id: "m2" }],
    memories: [{ id: "m1", note: "N1", deleted_at: null }, { id: "m2", note: "N2", deleted_at: "t" }],
  }
  const fake = new FakeSupabase(t, { echo: (a) => a })
  return { fake, db: fake.client }
}

describe("fake-supabase: PostgREST semantics", () => {
  it("eq with null or undefined throws (the app must use is)", () => {
    const { db } = world()
    expect(() => db.from("ticket_runs").select("id").eq("branch", null)).toThrow(/use is/)
    expect(() => db.from("ticket_runs").select("id").eq("branch", undefined)).toThrow(/use is/)
  })

  it("neq, eq, in and lt do not match a null column; in with an empty list matches nothing", async () => {
    const { db } = world()
    expect((await db.from("ticket_runs").select("id").neq("branch", "x")).data).toEqual([{ id: "r3" }])
    expect((await db.from("ticket_runs").select("id").in("ticket_id", [])).data).toEqual([])
    expect((await db.from("ticket_runs").select("id").lt("branch", "z")).data).toEqual([{ id: "r2" }, { id: "r3" }])
    expect((await db.from("ticket_runs").select("id").is("branch", null)).data).toEqual([{ id: "r1" }])
    expect((await db.from("ticket_runs").select("id").not("branch", "is", null)).data).toEqual([{ id: "r2" }, { id: "r3" }])
  })

  it("or() is one more condition, ANDed with the other filters", async () => {
    const { db } = world()
    const out = await db.from("activity").select("id").eq("user_id", "u1").or("memory_id.is.null,memory_id.not.in.(m1)")
    expect(out.data).toEqual([{ id: "a1" }])
    const quoted = await db.from("ticket_runs").select("id").or('branch.is.null,branch.neq."x"')
    expect(quoted.data).toEqual([{ id: "r1" }, { id: "r3" }])
  })

  it("a filter on an embed drops the parent only with !inner", async () => {
    const { db } = world()
    const inner = await db.from("ticket_runs").select("id, tickets!inner(code)").eq("tickets.code", "SLOT-101")
    expect(inner.data).toEqual([{ id: "r1", tickets: { code: "SLOT-101" } }, { id: "r3", tickets: { code: "SLOT-101" } }])
    const loose = await db.from("ticket_runs").select("id, tickets(code)").eq("tickets.code", "SLOT-101")
    expect(loose.data).toEqual([{ id: "r1", tickets: { code: "SLOT-101" } }, { id: "r2", tickets: null }, { id: "r3", tickets: { code: "SLOT-101" } }])
  })

  it("maybeSingle with several rows is an error; with none it is null; single with none is an error", async () => {
    const { db } = world()
    expect((await db.from("ticket_runs").select("id").eq("user_id", "u1").maybeSingle()).error?.code).toBe("PGRST116")
    expect(await db.from("ticket_runs").select("id").eq("id", "nope").maybeSingle()).toMatchObject({ data: null, error: null })
    expect((await db.from("ticket_runs").select("id").eq("id", "nope").single()).error?.code).toBe("PGRST116")
    expect((await db.from("ticket_runs").select("id").eq("id", "r1").single()).data).toEqual({ id: "r1" })
  })

  it("count with head returns only the count; count without head keeps the rows", async () => {
    const { db } = world()
    expect(await db.from("ticket_runs").select("id", { count: "exact", head: true }).eq("user_id", "u1")).toMatchObject({ data: null, count: 2 })
    expect(await db.from("ticket_runs").select("id", { count: "exact" }).eq("user_id", "u1").limit(1)).toMatchObject({ data: [{ id: "r1" }], count: 2 })
  })

  it("order puts nulls last on ascending and first on descending, and limit cuts after the order", async () => {
    const { db } = world()
    expect((await db.from("ticket_runs").select("id").order("branch", { ascending: true }).limit(1)).data).toEqual([{ id: "r2" }])
    expect((await db.from("ticket_runs").select("id").order("branch", { ascending: false }).limit(1)).data).toEqual([{ id: "r1" }])
  })

  it("an unknown method or operator throws instead of passing silently", async () => {
    const { db } = world()
    const query = db.from("ticket_runs").select("id") as unknown as Record<string, unknown>
    expect(query.ilike).toBeUndefined()
    expect(() => db.from("ticket_runs").select("id").or("branch.like.x")).toThrow(/unsupported or\(\) item/)
    expect(() => db.from("ticket_runs").select("id").not("branch", "like", "x")).toThrow(/unsupported operator/)
  })

  it("an unknown relation or a missing rpc handler throws", async () => {
    const { db } = world()
    await expect(Promise.resolve(db.from("tickets").select("id, nothing(x)"))).rejects.toThrow(/no relation/)
    expect(() => db.rpc("missing")).toThrow(/no handler/)
    expect((await db.rpc("echo", { a: 1 })).data).toEqual({ a: 1 })
  })

  it("mutations return the changed rows only after select(); upsert ignoreDuplicates skips a clash; insert clash is 23505", async () => {
    const { fake, db } = world()
    expect((await db.from("activity").update({ memory_id: "m9" }).eq("id", "a1")).data).toBeNull()
    expect((await db.from("activity").update({ memory_id: "m9" }).eq("id", "a1").select("id")).data).toEqual([{ id: "a1" }])
    expect((await db.from("standups").upsert({ ticket_run_id: "r1" }, { onConflict: "ticket_run_id", ignoreDuplicates: true }).select("id")).data).toHaveLength(1)
    expect((await db.from("standups").upsert({ ticket_run_id: "r1" }, { onConflict: "ticket_run_id", ignoreDuplicates: true }).select("id")).data).toEqual([])
    expect((await db.from("activity").insert({ user_id: "u1", dedupe_key: "d" })).error).toBeNull()
    expect((await db.from("activity").insert({ user_id: "u1", dedupe_key: "d" })).error?.code).toBe("23505")
    expect(fake.tables.standups).toHaveLength(1)
  })

  it("the journal keeps the rows that matched BEFORE limit and single, and the canary ignores the user filters", async () => {
    const { fake, db } = world()
    const first = await db.from("ticket_runs").select("id").eq("user_id", "u2").limit(1).maybeSingle()
    expect(first.data).toEqual({ id: "r3" })
    expect(fake.journal.at(-1)?.matched.map((r) => r.id)).toEqual(["r3"])
    fake.clearJournal()
    fake.canary = true
    await db.from("ticket_runs").select("id").eq("user_id", "u2").eq("status", "open").limit(1)
    expect(fake.journal.at(-1)?.matched.map((r) => r.id)).toEqual(["r1", "r3"])
    // the id of a user is a user filter on users only
    expect((await db.from("users").select("id").eq("id", "u1")).data).toHaveLength(2)
    expect((await db.from("tickets").select("id").eq("id", "t1")).data).toHaveLength(1)
  })

  it("numbers order and compare as numbers (10 after 9), also against a value that came as text", async () => {
    const fake = new FakeSupabase({ ticket_runs: [{ id: "r9", n: 9 }, { id: "r10", n: 10 }, { id: "r2", n: 2 }] }, {})
    const db = fake.client
    expect((await db.from("ticket_runs").select("id").order("n", { ascending: true })).data).toEqual([{ id: "r2" }, { id: "r9" }, { id: "r10" }])
    expect((await db.from("ticket_runs").select("id").lt("n", 10).order("n")).data).toEqual([{ id: "r2" }, { id: "r9" }])
    expect((await db.from("ticket_runs").select("id").gt("n", 9)).data).toEqual([{ id: "r10" }])
    expect((await db.from("ticket_runs").select("id").or("n.gt.9")).data).toEqual([{ id: "r10" }])
  })

  it("snapshot is a deep copy", () => {
    const { fake } = world()
    const before = fake.snapshot()
    fake.tables.users[0].deletion_started_at = "now"
    expect(before.users[0].deletion_started_at).toBeNull()
  })
})
