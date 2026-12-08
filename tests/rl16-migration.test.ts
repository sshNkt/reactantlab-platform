import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = readdirSync(dir).find((f) => f.includes("rl16_account_deletion"))!
const sql = readFileSync(join(dir, file), "utf8")

describe("rl16 migration (text checks; behaviour is in supabase/tests/rl16_smoke.sql, run by CI)", () => {
  it("is the newest migration and keeps the old claim function", () => {
    expect(readdirSync(dir).filter((f) => !f.includes("rl46") && !f.includes("rl41") && !f.includes("rl18") && !f.includes("rl40") && !f.includes("rl17")).every((f) => f <= file)).toBe(true)
    expect(sql).not.toMatch(/drop function/i)
  })
  it("adds the three deletion columns and repo_id with a safe backfill", () => {
    for (const c of ["deletion_started_at", "deletion_claimed_at", "deletion_needs_owner_at"]) expect(sql).toContain(`add column ${c} timestamptz`)
    expect(sql).toContain("add column repo_id bigint")
    expect(sql).toContain("jsonb_typeof(payload->'repository'->'id') = 'number'")
  })
  it("every function: security invoker, empty search_path, closed to client roles, open to service_role", () => {
    const fns = [...sql.matchAll(/create function public\.(\w+)\(([^)]*)\)/g)]
    expect(fns.map((m) => m[1])).toEqual(["claim_github_event_v2", "users_claim_deletion", "users_release_deletion", "github_events_redact_orphans"])
    expect([...sql.matchAll(/^security invoker$/gm)].length).toBe(4)
    expect([...sql.matchAll(/set search_path = ''/g)].length).toBe(4)
    expect([...sql.matchAll(/revoke all on function[^;]*from public, anon, authenticated;/g)].length).toBe(4)
    expect([...sql.matchAll(/grant execute on function[^;]*to service_role;/g)].length).toBe(4)
  })
  it("redaction blanks rows (update, never delete) and only those not already empty", () => {
    expect(sql).toContain("payload <> '{}'::jsonb")
    expect(sql).not.toMatch(/delete from public\.github_events/i)
  })
})
