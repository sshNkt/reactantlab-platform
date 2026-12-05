import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = readdirSync(dir).find((f) => f.includes("rl41_github_events_retention"))!
const sql = readFileSync(join(dir, file), "utf8")
const PREDICATE = "payload <> '{}'::jsonb"

describe("rl41 migration (text checks; behaviour is in supabase/tests/rl41_retention_smoke.sql, run by CI)", () => {
  it("exists and only adds: no drop, no delete", () => {
    expect(file).toBeDefined()
    expect(sql).not.toMatch(/\bdrop\b/i)
    expect(sql).not.toMatch(/delete\s+from/i)
  })
  it("the function is security invoker, has an empty search_path, is closed to client roles and open to service_role", () => {
    expect(sql).toMatch(/create function public\.github_events_redact_expired\(p_older_than_days integer, p_limit integer\)/)
    expect(sql).toMatch(/^security invoker$/m)
    expect(sql).toContain("set search_path = ''")
    expect(sql).toMatch(/revoke all on function public\.github_events_redact_expired\(integer, integer\) from public, anon, authenticated;/)
    expect(sql).toMatch(/grant execute on function public\.github_events_redact_expired\(integer, integer\) to service_role;/)
  })
  it("the index and the function use the same predicate as github_events_redact_orphans", () => {
    const orphans = readFileSync(join(dir, readdirSync(dir).find((f) => f.includes("rl16_account_deletion"))!), "utf8")
    expect(orphans).toContain(PREDICATE)
    expect(sql).toMatch(new RegExp(`create index github_events_unredacted_idx on public\\.github_events \\(received_at\\) where ${PREDICATE.replace(/[|\\^$.*+?()[\]{}]/g, "\\$&")};`))
    expect(sql).toContain(`where e.${PREDICATE}`)
  })
  it("blanks payload and repo only, by update", () => {
    expect(sql).toContain("set payload = '{}'::jsonb, repo = null")
    expect(sql).not.toMatch(/delivery_id\s*=|repo_id\s*=|processed_at\s*=|claimed_at\s*=/)
  })
  it("CI runs the smoke test of this migration", () => {
    const ci = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8")
    expect(ci).toContain("supabase/tests/rl41_retention_smoke.sql")
  })
})
