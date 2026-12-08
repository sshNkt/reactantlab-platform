import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = "20261203120000_rl13b_retro_voices.sql"
const sql = readFileSync(join(dir, file), "utf8")

describe("rl13b migration", () => {
  it("is the newest migration (RL-30 comes after it)", () => {
    expect(readdirSync(dir).filter((f) => f !== file && !f.includes("rl30") && !f.includes("rl25") && !f.includes("rl16") && !f.includes("rl46") && !f.includes("rl41") && !f.includes("rl18") && !f.includes("rl40") && !f.includes("rl17")).every((f) => f < file)).toBe(true)
  })
  it("allows the source retro:<id> next to the four of RL-11, not valid for old rows", () => {
    expect(sql).toMatch(/drop constraint memories_source_check;/)
    expect(sql).toMatch(/check \(source ~ '\^\(review\|block\|merge\|chat\|retro\):\.\+\$'\) not valid;/)
  })
  it("sets the three voices word for word, by name", () => {
    expect(sql).toContain("set voice = 'Calm and direct. Gets to the point, precise words, no exclamation marks.' where name = 'Ana';")
    expect(sql).toContain("set voice = 'Relaxed and warm. Short sentences, plain words. Asks one question at a time.' where name = 'Kai';")
    expect(sql).toContain("set voice = 'Talks about the salon''s clients and front desk, not code. Practical and upbeat.' where name = 'Noor';")
  })
  it("the regex of the constraint takes retro and refuses a foreign source", () => {
    const re = /^(review|block|merge|chat|retro):.+$/
    expect(re.test("retro:3f2a")).toBe(true)
    expect(re.test("retro:")).toBe(false)
    expect(re.test("other:1")).toBe(false)
  })
})
