import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = readdirSync(dir).find((f) => f.includes("rl18_beta_access"))!
const sql = readFileSync(join(dir, file), "utf8")
const ci = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8")

describe("rl18 migration (text checks; behaviour is in supabase/tests/rl18_smoke.sql, run by CI)", () => {
  it("only adds: no drop, no delete, no rewrite of existing rows", () => {
    expect(sql).not.toMatch(/drop (table|column|function|view|trigger)/i)
    expect(sql).not.toMatch(/^(delete from|update public\.users)/im)
  })
  it("every function: security invoker, empty search_path, nothing for client roles; only the capture function for service_role", () => {
    const fns = [...sql.matchAll(/create function ((?:public|private)\.\w+)\(/g)].map((m) => m[1])
    expect(fns).toEqual(["private.users_set_access_opened_at", "public.beta_claim_signup", "private.beta_add_invitee", "private.beta_reinvite"])
    expect([...sql.matchAll(/^security invoker$/gm)].length).toBe(4)
    expect([...sql.matchAll(/set search_path = ''/g)].length).toBe(4)
    expect([...sql.matchAll(/revoke all on function[^;]*from public, anon, authenticated;/g)].length).toBe(4)
    expect([...sql.matchAll(/grant execute on function[^;]*to service_role;/g)].map((m) => m[0])).toEqual([
      "grant execute on function public.beta_claim_signup(uuid, bigint, text, text, text) to service_role;",
    ])
  })
  it("the table has RLS on, no policy, no client grants, and cascades with the account", () => {
    expect(sql).toContain("alter table public.beta_access enable row level security;")
    expect(sql).not.toMatch(/create policy/i)
    expect(sql).toContain("revoke all on table public.beta_access from public, anon, authenticated;")
    expect(sql).toContain("references public.users(id) on delete cascade")
    expect(sql).toContain("check (github_login ~ '^[a-z0-9][a-z0-9-]{0,38}$')")
  })
  it("the funnel view is private, runs with the rights of the caller and is closed to client roles", () => {
    expect(sql).toContain("create view private.funnel_users with (security_invoker = true)")
    expect(sql).toContain("revoke all on table private.funnel_users from public, anon, authenticated;")
  })
  it("CI runs the smoke test", () => {
    expect(ci).toContain("supabase/tests/rl18_smoke.sql")
  })
})
