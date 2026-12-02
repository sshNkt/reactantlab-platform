import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const read = (name: string) => readFileSync(join(process.cwd(), "supabase/migrations", name), "utf8")
const obs = read("20261205120000_rl25_branch_obs.sql")
const pause = read("20261205130000_rl25_rate_pause.sql")

describe("rl25 migrations (text checks; the behaviour is in supabase/tests/rl25_smoke.sql, run by CI)", () => {
  it("branch_obs: a column next to branch_heads, the old function stays (migration 2 drops it after the deploy)", () => {
    expect(obs).toMatch(/add column branch_obs jsonb not null default '\{\}'::jsonb;/)
    expect(obs).not.toMatch(/drop (function|column)/i)
    expect(obs).toMatch(/create function public\.ticket_record_branch_head\(p_ticket_run_id uuid, p_branch text, p_sha text, p_observed_at timestamptz\)/)
  })
  it("the new function: locked row, equal time is stale, future refused, only service_role may run it", () => {
    expect(obs).toContain("private.lock_ticket_run(p_ticket_run_id)")
    expect(obs).toContain("p_observed_at <= v_at")
    expect(obs).toContain("p_observed_at > now() + interval '5 minutes'")
    expect(obs).toContain("set search_path = ''")
    expect(obs).toMatch(/revoke all on function public\.ticket_record_branch_head\(uuid, text, text, timestamptz\) from public, anon, authenticated;/)
    expect(obs).toMatch(/grant execute on function public\.ticket_record_branch_head\(uuid, text, text, timestamptz\) to service_role;/)
  })
  it("the pause: one row, RLS without policies, forward only, one hour at most, only service_role", () => {
    expect(pause).toContain("id boolean primary key default true check (id)")
    expect(pause).toContain("enable row level security")
    expect(pause).not.toMatch(/create policy/i)
    expect(pause).toContain("on conflict (id) do update")
    expect(pause).toContain("greatest(coalesce(g.paused_until, now())")
    expect(pause).toContain("least(")
    expect(pause).toContain("3600")
    expect(pause).toMatch(/grant execute on function public\.github_rate_pause_set\(integer\) to service_role;/)
    expect(pause).toMatch(/revoke all on table public\.github_rate_pause from public, anon, authenticated;/)
  })
})
