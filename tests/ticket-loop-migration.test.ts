import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261118120000_ticket_loop.sql"), "utf8")

describe("ticket loop migration", () => {
  it("uses the new ticket statuses and moves old rows", () => {
    expect(sql).toMatch(/check \(status in \('locked', 'open', 'in_progress', 'in_review', 'done'\)\)/)
    expect(sql).toMatch(/set status = 'locked' where status = 'todo'/)
    expect(sql).toMatch(/alter column status set default 'locked'/)
  })
  it("adds the step fields and the unique ticket run", () => {
    for (const c of ["read_at", "branch", "branch_pushed_at", "pushed_at", "head_sha", "last_run_id bigint", "last_run_attempt integer"]) {
      expect(sql).toContain(`add column ${c}`)
    }
    expect(sql).toMatch(/unique \(sprint_run_id, ticket_id\)/)
    expect(sql).toMatch(/unique \(sprint_id, position\)/)
  })
  it("adds completion and reconcile columns", () => {
    expect(sql).toMatch(/sprint_runs add column completed_at timestamptz/)
    expect(sql).toMatch(/sprint_runs add column reconciled_at timestamptz/)
  })
  it("locks the activity table to the server for writes", () => {
    expect(sql).toMatch(/alter table public\.activity enable row level security/)
    expect(sql).toMatch(/revoke all on table public\.activity from anon, authenticated/)
    expect(sql).toMatch(/grant select on table public\.activity to authenticated/)
    expect(sql).toMatch(/grant select, insert on table public\.activity to service_role/)
    expect(sql).toMatch(/create policy "activity_select_own" on public\.activity\s+for select to authenticated/)
    expect(sql).not.toMatch(/for\s+(insert|update|delete|all)\b/i)
    expect(sql).toMatch(/activity_user_id_created_at_idx on public\.activity\(user_id, created_at desc\)/)
  })
  it("seeds only [mock] texts for the three tickets of sprint 1", () => {
    const seed = sql.slice(sql.indexOf("insert into public.tickets"))
    for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) expect(seed).toContain(`'${code}'`)
    expect(seed).toMatch(/on conflict \(code\) do update/)
    const texts = [...seed.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]).filter((t) => /\s/.test(t) && !t.startsWith("{") && !t.startsWith("["))
    const plain = texts.filter((t) => !/^\s*$/.test(t) && !t.startsWith("00000000") && !/^\[?"/.test(t))
    for (const t of plain) expect(t.startsWith("[mock]"), t).toBe(true)
    expect((seed.match(/"text": "\[mock\]/g) ?? []).length).toBe((seed.match(/"text":/g) ?? []).length)
  })
})
