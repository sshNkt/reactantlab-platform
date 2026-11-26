import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261127120000_rl12_ai_calls.sql"), "utf8")

describe("rl12 ai_calls migration", () => {
  it("locks the table to the server", () => {
    expect(sql).toMatch(/alter table public\.ai_calls enable row level security/)
    expect(sql).toMatch(/revoke all on table public\.ai_calls from anon, authenticated/)
    expect(sql).not.toMatch(/create policy/i)
  })
  it("keeps the spend when a user is deleted", () => {
    expect(sql).toMatch(/user_id uuid references public\.users\(id\) on delete set null/)
  })
  it("reserves under an advisory lock with limits passed as parameters", () => {
    expect(sql).toMatch(/pg_advisory_xact_lock/)
    expect(sql).toMatch(/p_global_budget_usd numeric/)
    expect(sql).toMatch(/p_user_budget_usd numeric/)
    expect(sql).toMatch(/p_ticket_limit integer/)
    expect(sql).toMatch(/date_trunc\('month', now\(\) at time zone 'utc'\)/)
  })
  it("counts unfinished reservations in the budget at any age, and only the ticket count goes stale", () => {
    expect(sql).toMatch(/create function public\.ai_month_spend\(p_user_id uuid\)/)
    const spend = sql.slice(sql.indexOf("create function public.ai_month_spend"), sql.indexOf("-- Returns jsonb: {status:'reserved'"))
    expect(spend).not.toMatch(/make_interval|stale/)
    const reserve = sql.slice(sql.indexOf("create function public.reserve_ai_call"), sql.indexOf("create function public.finish_ai_call"))
    expect(reserve.match(/make_interval/g)).toHaveLength(1)
  })
  it("grants execute to service_role only on all three functions", () => {
    for (const fn of ["ai_month_spend", "reserve_ai_call", "finish_ai_call"]) {
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${fn}[^;]*to service_role`))
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}[^;]*from public, anon, authenticated`))
    }
  })
})
