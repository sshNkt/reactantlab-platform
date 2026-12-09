import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { copy } from "@/lib/copy"

const dir = join(process.cwd(), "supabase/migrations")
const file = "20261202120000_rl11_personas.sql"
const sql = readFileSync(join(dir, file), "utf8")
const rows = [...sql.matchAll(/\('([0-9a-f-]{36})',\s*'([^']+)',\s*'([^']*)',\s*'([^']*)'\)/g)].map((m) => ({ id: m[1], name: m[2], role: m[3], voice: m[4] }))

describe("rl11 personas migration", () => {
  it("sorts after the earlier migrations", () => {
    // The voices come later, in 20261203120000_rl13b_retro_voices.sql (tests/rl13b-migration.test.ts).
    expect(readdirSync(dir).filter((f) => f !== file && !f.includes("rl13b") && !f.includes("rl30") && !f.includes("rl25") && !f.includes("rl16") && !f.includes("rl46") && !f.includes("rl41") && !f.includes("rl18") && !f.includes("rl40") && !f.includes("rl17")).every((f) => f < file)).toBe(true)
  })
  it("inserts exactly three teammates with fixed ids and unique names, roles from the copy, voice empty", () => {
    expect(rows.map((r) => r.name)).toEqual(["Ana", "Kai", "Noor"])
    expect(new Set(rows.map((r) => r.id)).size).toBe(3)
    expect(rows.map((r) => r.id)).toEqual(["00000000-0000-4000-8000-000000000301", "00000000-0000-4000-8000-000000000302", "00000000-0000-4000-8000-000000000303"])
    for (const r of rows) {
      expect(r.voice).toBe("")
      expect(r.role).toBe(copy.team.members.find((m) => m.name === r.name)?.role)
    }
  })
  it("is an upsert by id, keeps the voice on a repeat, and makes the name unique", () => {
    expect(sql).toMatch(/on conflict \(id\) do update\s+set name = excluded\.name,\s+role = excluded\.role;/)
    expect(sql).not.toMatch(/voice = excluded\.voice/)
    expect(sql).toMatch(/create unique index personas_name_key on public\.personas \(name\);/)
  })
  it("no other migration inserts personas (after all migrations: three rows)", () => {
    const others = readdirSync(dir).filter((f) => f !== file).map((f) => readFileSync(join(dir, f), "utf8"))
    expect(others.some((t) => /insert into public\.personas/i.test(t))).toBe(false)
  })
})
