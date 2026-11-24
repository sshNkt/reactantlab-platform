import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261119120000_ticket_transitions.sql"), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")
const functions = [...sql.matchAll(/create function ((?:public|private)\.\w+)\(([\s\S]*?)\) returns/g)].map((m) => ({ name: m[1], args: m[2] }))
const body = (name: string) => sql.slice(sql.indexOf(`create function ${name}(`)).split(/\n\$\$;/)[0]

describe("ticket transitions migration", () => {
  it("defines the transition functions", () => {
    const names = functions.map((f) => f.name)
    for (const n of ["ticket_link_pr", "ticket_unlink_pr", "ticket_apply_run", "ticket_merge", "ticket_apply_merged_run", "sprint_settle"]) expect(names).toContain(`public.${n}`)
  })
  it("every function is security invoker with an empty search_path", () => {
    expect(sql.match(/security invoker/g)).toHaveLength(functions.length)
    expect(sql.match(/set search_path = ''/g)).toHaveLength(functions.length)
    expect(sql).not.toMatch(/security definer/i)
  })
  it("execute only for service_role", () => {
    expect(sql.match(/^revoke all on function .* from public, anon, authenticated;$/gm)).toHaveLength(functions.length)
    expect(sql.match(/^grant execute on function .* to service_role;$/gm)).toHaveLength(functions.length)
    expect(sql).not.toMatch(/^grant .* to (anon|authenticated|public)\b/m)
  })
  it("locks the sprint run before the ticket run", () => {
    const lock = body("private.lock_ticket_run")
    expect(lock.indexOf("from public.sprint_runs where id = v_sprint_run_id for no key update")).toBeGreaterThan(-1)
    expect(lock.indexOf("from public.sprint_runs")).toBeLessThan(lock.indexOf("from public.ticket_runs where id = p_ticket_run_id for no key update"))
    for (const f of ["ticket_link_pr", "ticket_unlink_pr", "ticket_apply_run", "ticket_merge", "ticket_apply_merged_run"]) expect(body(`public.${f}`)).toContain("private.lock_ticket_run(")
    expect(body("public.sprint_settle")).toMatch(/from public\.sprint_runs where id = p_sprint_run_id for no key update/)
  })
  it("a link needs base main and a result carries pr_number", () => {
    expect(body("public.ticket_link_pr")).toContain("p_base is distinct from 'main'")
    expect(body("public.ticket_apply_run")).toContain("jsonb_build_object('pr_number', p_pr")
  })
  it("activity rows are idempotent by dedupe_key", () => {
    expect((sql.match(/insert into public\.activity/g) ?? []).length).toBe((sql.match(/on conflict \(user_id, dedupe_key\) do nothing/g) ?? []).length)
  })
  it("helpers live in the private schema, closed to the API roles", () => {
    expect(sql).toMatch(/create schema if not exists private;/)
    expect(sql).toMatch(/revoke all on schema private from public, anon, authenticated;/)
    expect(sql).toMatch(/grant usage on schema private to service_role;/)
    expect(sql).not.toMatch(/public\._/)
    expect(functions.filter((f) => f.name.startsWith("private.")).map((f) => f.name).sort()).toEqual(["private.lock_ticket_run", "private.sprint_settle_locked", "private.ticket_close_locked"])
  })
  it("row locks are NO KEY UPDATE, and the force mode is gone", () => {
    expect(sql).not.toMatch(/for update/i)
    expect(sql.match(/for no key update/g)!.length).toBeGreaterThanOrEqual(4)
    expect(sql).not.toMatch(/force/)
  })
  it("every public function raises on invalid input", () => {
    for (const f of ["ticket_link_pr", "ticket_unlink_pr", "ticket_apply_run", "ticket_merge", "ticket_apply_merged_run", "sprint_settle"]) {
      const b = body(`public.${f}`)
      expect(b, f).toMatch(new RegExp(`raise exception '${f}: bad input'`))
      expect(b, f).toMatch(/p_\w+ is null/)
    }
    for (const f of ["ticket_apply_run", "ticket_apply_merged_run"]) {
      const b = body(`public.${f}`)
      for (const c of ["p_pr < 1", "p_run_id < 1", "p_attempt < 1", "p_head_sha = ''"]) expect(b, `${f} ${c}`).toContain(c)
    }
    expect(body("public.ticket_merge")).toContain("p_head_sha = ''")
  })
  it("the link raises before it locks, and a base other than main stays a normal refusal", () => {
    const b = body("public.ticket_link_pr")
    expect(b.indexOf("raise exception 'ticket_link_pr: bad input'")).toBeGreaterThan(-1)
    expect(b.indexOf("raise exception")).toBeLessThan(b.indexOf("private.lock_ticket_run("))
    expect(b).toContain("p_mode not in ('keep', 'newer')")
    expect(b).toContain("'base'")
    expect(b).not.toContain("bad_input")
  })
  it("backfills pr_number of old reports only for the head of the linked PR", () => {
    expect(sql).toMatch(/set tests_result = tests_result \|\| jsonb_build_object\('pr_number', pr_number\)/)
    expect(sql).toMatch(/not \(tests_result \? 'pr_number'\)/)
    expect(sql).toMatch(/tests_result ->> 'head_sha' = head_sha/)
  })
})
