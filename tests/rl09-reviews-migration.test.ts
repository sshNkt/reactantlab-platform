import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261129120000_rl09_reviews.sql"), "utf8")

describe("rl09 reviews migration", () => {
  it("adds the review columns and uniqueness per head commit", () => {
    expect(sql).toMatch(/add column head_sha text not null/)
    expect(sql).toMatch(/unique \(ticket_run_id, head_sha\)/)
    expect(sql).toMatch(/status in \('pending', 'done'\)/)
    expect(sql).toMatch(/'ok', 'reused', 'limit', 'budget', 'error', 'too_large', 'stub'/)
    expect(sql).toMatch(/alter column comment drop not null/)
  })
  it("updates only on a strictly newer grade run and keeps AI fields", () => {
    const fn = sql.slice(sql.indexOf("create function public.review_upsert_for_grade"), sql.indexOf("create function public.claim_review"))
    expect(fn).toMatch(/\(excluded\.grade_run_id, excluded\.grade_run_attempt\)\s+>/)
    expect(fn).toMatch(/errcode = 'check_violation'/)
    expect(fn).not.toMatch(/github_review_id\s*=|comment\s*=|diff_hash\s*=|ai_outcome\s*=/)
  })
  it("rejects a null status and half-set grade pair", () => {
    expect(sql).toMatch(/p_status is null or p_status not in \('pending', 'done'\)/)
    expect(sql).toMatch(/constraint reviews_grade_run_pair_check\s+check \(\(grade_run_id is null\) = \(grade_run_attempt is null\)\)/)
  })
  it("checks the head_sha format like REAL_SHA", () => {
    expect(sql).toContain("constraint reviews_head_sha_format_check")
    expect(sql).toContain("check (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')")
  })
  it("claims atomically with a validated lease", () => {
    const fn = sql.slice(sql.indexOf("create function public.claim_review"), sql.indexOf("create or replace function public.reserve_ai_call"))
    expect(fn).toMatch(/p_lease_seconds < 1/)
    expect(fn).toMatch(/status = 'pending'/)
    expect(fn).toMatch(/lease_until is null or r\.lease_until < now\(\)/)
  })
  it("counts billed review errors only for purpose review", () => {
    expect(sql).toMatch(/p_purpose = 'review' and c\.status = 'error' and coalesce\(c\.cost_usd, 0\) > 0/)
  })
  it("grants execute to service_role only", () => {
    for (const fn of ["review_upsert_for_grade", "claim_review", "reserve_ai_call"]) {
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${fn}[^;]*to service_role`))
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}[^;]*from public, anon, authenticated`))
    }
  })
})
