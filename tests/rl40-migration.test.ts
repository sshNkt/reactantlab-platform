import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = "20261210120000_rl40_drop_branch_heads.sql"
const sql = readFileSync(join(dir, file), "utf8")
const code = sql
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")
const rl25 = readFileSync(join(dir, "20261205120000_rl25_branch_obs.sql"), "utf8")
const fnOf = (text: string) => text.slice(text.indexOf("function public.ticket_record_branch_head(p_ticket_run_id uuid, p_branch text, p_sha text, p_observed_at"), text.indexOf("$$;", text.indexOf("returns jsonb")) + 3)

describe("rl40 migration (text checks; behaviour is in supabase/tests/rl40_drop_branch_heads_smoke.sql, run by CI)", () => {
  it("is the newest migration", () => {
    expect(readdirSync(dir).filter((f) => f !== file && !f.includes("rl17")).every((f) => f < file)).toBe(true)
  })
  it("drops exactly the 3-argument function and the column, nothing else, without cascade", () => {
    expect(code.match(/^drop function .*;$/gm)).toEqual(["drop function if exists public.ticket_record_branch_head(uuid, text, text);"])
    expect(code.match(/^alter table .*;$/gm)).toEqual(["alter table public.ticket_runs drop column if exists branch_heads;"])
    expect(code).not.toMatch(/cascade|drop (table|index|trigger|view|policy|schema)/i)
  })
  it("the 4-argument function is the one of RL-25 without the write to branch_heads", () => {
    const next = fnOf(code).replace("create or replace function", "create function")
    expect(next).not.toContain("branch_heads")
    const old = fnOf(rl25)
    expect(old).toContain("branch_heads")
    const stripped = old.replace(/,\n\s+-- kept in step[^\n]*\n\s+branch_heads = [^\n]*\n/, "\n")
    expect(next).toBe(stripped)
    expect(next).toContain("security invoker")
    expect(next).toContain("set search_path = ''")
  })
  it("grants stay: execute only for service_role", () => {
    expect(code).toMatch(/revoke all on function public\.ticket_record_branch_head\(uuid, text, text, timestamptz\) from public, anon, authenticated;/)
    expect(code).toMatch(/grant execute on function public\.ticket_record_branch_head\(uuid, text, text, timestamptz\) to service_role;/)
  })
  it("sets lock_timeout for the session and resets it at the end (no begin/commit, no leak into later migrations)", () => {
    expect(code).toMatch(/^set lock_timeout = '5s';$/m)
    expect(code.trim().endsWith("reset lock_timeout;")).toBe(true)
    expect(code.indexOf("set lock_timeout")).toBeLessThan(code.indexOf("create or replace function"))
    expect(code).not.toMatch(/^(begin|commit);$/im)
  })
  it("the function is replaced before the column goes", () => {
    expect(code.indexOf("create or replace function")).toBeLessThan(code.indexOf("drop column if exists branch_heads"))
  })
  it("CI runs the smoke after the earlier ones, before the database stops", () => {
    const ci = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8")
    const at = ci.indexOf("supabase/tests/rl40_drop_branch_heads_smoke.sql")
    expect(at).toBeGreaterThan(ci.indexOf("supabase/tests/rl39_isolation_smoke.sql"))
    expect(at).toBeLessThan(ci.indexOf("supabase stop"))
  })
})
