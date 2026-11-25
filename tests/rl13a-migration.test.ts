import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261125120000_rl13a_retro_sprint2.sql"), "utf8")

// The SQL itself runs only against a database (applied by the owner); these checks pin the shape that the code relies on.
describe("RL-13a migration", () => {
  it("fills the titles of both sprints from the content document and makes the column not null", () => {
    expect(sql).toContain("'First booking, end to end' where id = '00000000-0000-4000-8000-000000000011'")
    expect(sql).toContain("'Clients manage their bookings' where id = '00000000-0000-4000-8000-000000000012'")
    expect(sql).toMatch(/alter column title set not null/)
  })
  it("keeps retro answers away from anon and authenticated", () => {
    expect(sql).toMatch(/enable row level security/)
    expect(sql).toMatch(/revoke all on table public\.retro_feedback from anon, authenticated/)
    expect(sql).toMatch(/grant select, insert on table public\.retro_feedback to service_role/)
    expect(sql).not.toMatch(/create policy/)
    expect(sql).not.toMatch(/grant [^;]*retro_feedback to authenticated/)
  })
  it("has the four AI share codes the form sends, a unique run and a length limit", () => {
    expect(sql).toContain("'0-25', '25-50', '50-75', '75-100'")
    expect(sql).toMatch(/sprint_run_id uuid not null unique references public\.sprint_runs\(id\) on delete cascade/)
    expect(sql).toMatch(/char_length\(useful\) <= 2000/)
  })
  it("start_next_sprint refuses until the finished sprint has a retro answer", () => {
    expect(sql).toMatch(/from public\.retro_feedback where sprint_run_id = v_run\.id/)
    expect(sql).toContain("'no_feedback'")
  })
  it("start_next_sprint is empty-search_path, idempotent and for service_role only", () => {
    expect(sql).toMatch(/create function public\.start_next_sprint\(p_user_id uuid\) returns jsonb/)
    expect(sql).toMatch(/set search_path = ''/)
    expect(sql).toMatch(/on conflict \(user_id, sprint_id\) do nothing/)
    expect(sql).toMatch(/revoke all on function public\.start_next_sprint\(uuid\) from public, anon, authenticated/)
    expect(sql).toMatch(/grant execute on function public\.start_next_sprint\(uuid\) to service_role/)
  })
})
