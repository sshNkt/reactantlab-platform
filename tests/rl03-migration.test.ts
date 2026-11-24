import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261124120000_rl03_ticket_content.sql"), "utf8")

describe("RL-03 ticket content migration", () => {
  it("is an upsert without mock texts", () => {
    expect(sql).not.toContain("[mock]")
    expect(sql).toMatch(/on conflict \(code\) do update set/)
    expect(sql).toMatch(/on conflict \(id\) do update set/)
  })
  it("has 69 criteria split 6/15/13/16/9/10 across the six tickets", () => {
    const counts = ["SLOT-101", "SLOT-102", "SLOT-103", "SLOT-201", "SLOT-202", "SLOT-203"].map(
      (code) => sql.match(new RegExp(`"id": "${code}/(API|UI)/AC\\d+"`, "g"))?.length ?? 0,
    )
    expect(counts).toEqual([6, 15, 13, 16, 9, 10])
  })
  it("uses only allowed ticket types and the kai branch for SLOT-202", () => {
    const types = [...sql.matchAll(/'(bugfix|feature|code_review)', \d, '/g)].map((m) => m[1])
    expect(types).toEqual(["bugfix", "feature", "feature", "feature", "code_review", "feature"])
    expect(sql).toContain("'kai/cancel-booking'")
  })
  it("keeps the ids of the existing tickets and uses 36-char uuids", () => {
    for (const id of ["0101", "0102", "0103", "0201", "0202", "0203", "0011", "0012"]) expect(sql).toContain(`'00000000-0000-4000-8000-00000000${id}'`)
    for (const m of sql.matchAll(/'(00000000-[0-9a-f-]+)'/g)) expect(m[1]).toHaveLength(36)
  })
})
