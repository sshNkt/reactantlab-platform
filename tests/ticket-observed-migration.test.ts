import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261119150000_ticket_observed_state.sql"), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")
const functions = [...sql.matchAll(/create function ((?:public|private)\.\w+)\(([\s\S]*?)\) returns/g)].map((m) => ({ name: m[1], args: m[2] }))
const body = (name: string) => sql.slice(sql.indexOf(`create function ${name}(`)).split(/\n\$\$;/)[0]
const NAMES = ["ticket_link_pr", "ticket_unlink_pr", "ticket_merge"]

describe("ticket observed state migration", () => {
  it("adds the columns", () => {
    expect(sql).toMatch(/add column pr_observed jsonb not null default '\{\}'::jsonb;/)
    expect(sql).not.toMatch(/pr_observed_at|pr_observed_number/)
    expect(sql).toMatch(/add column branch_heads jsonb not null default '\{\}'::jsonb;/)
  })
  it("replaces the three functions: old signatures dropped, new ones take p_observed_at", () => {
    expect(sql.match(/^drop function public\.(\w+)\(/gm)).toHaveLength(3)
    expect(functions.map((f) => f.name).sort()).toEqual(NAMES.map((n) => `public.${n}`).sort())
    for (const f of functions) expect(f.args).toMatch(/p_observed_at timestamptz/)
  })
  it("security invoker, empty search_path, execute only for service_role", () => {
    expect(sql.match(/security invoker/g)).toHaveLength(3)
    expect(sql.match(/set search_path = ''/g)).toHaveLength(3)
    expect(sql).not.toMatch(/security definer/i)
    expect(sql.match(/^revoke all on function .* from public, anon, authenticated;$/gm)).toHaveLength(3)
    expect(sql.match(/^grant execute on function .* to service_role;$/gm)).toHaveLength(3)
  })
  it("input is checked before the lock, a null time is bad input, the lock order is the common helper", () => {
    for (const n of NAMES) {
      const b = body(`public.${n}`)
      expect(b, n).toMatch(new RegExp(`raise exception '${n}: bad input'`))
      expect(b, n).toMatch(/p_observed_at is null/)
      expect(b.indexOf("bad input"), n).toBeLessThan(b.indexOf("private.lock_ticket_run("))
    }
  })
  it("the time rules are in the functions", () => {
    expect(body("public.ticket_link_pr")).toContain("'stale'")
    expect(body("public.ticket_link_pr")).toContain("'same_time_conflict'")
    expect(body("public.ticket_unlink_pr")).toContain("'stale'")
    expect(body("public.ticket_unlink_pr")).toContain("'same_time_conflict'")
    expect(body("public.ticket_merge")).toContain("'stale'")
  })
  it("link and unlink take p_reread (default false); merge does not", () => {
    for (const n of ["ticket_link_pr", "ticket_unlink_pr"]) expect(functions.find((f) => f.name === `public.${n}`)!.args).toMatch(/p_reread boolean default false/)
    expect(functions.find((f) => f.name === "public.ticket_merge")!.args).not.toMatch(/p_reread/)
    expect(body("public.ticket_link_pr")).toMatch(/not p_reread\s+and \(v\.pr_number is distinct from p_pr or v\.head_sha is distinct from p_head_sha\)/)
    expect(body("public.ticket_unlink_pr")).toMatch(/not p_reread/)
  })
  it("observations are per PR: the entry of the PR is compared and only that entry is written", () => {
    for (const n of NAMES) {
      const b = body(`public.${n}`)
      expect(b, n).toContain("v.pr_observed ->> p_pr::text")
      expect(b, n).toMatch(/pr_observed = pr_observed \|\| jsonb_build_object\(p_pr::text, p_observed_at\)/)
    }
  })
  it("old reports lose pr_number", () => {
    expect(sql).toMatch(/update public\.ticket_runs\s+set tests_result = tests_result - 'pr_number'\s+where tests_result \? 'pr_number';/)
  })
})
