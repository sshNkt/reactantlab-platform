import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
const file = files.find((f) => f.includes("rl17_org_protection"))!
const sql = readFileSync(join(dir, file), "utf8")

describe("rl17 migration (text checks)", () => {
  it("is the last file by time and only adds", () => {
    expect(files[files.length - 1]).toBe(file)
    expect(file).toMatch(/^\d{14}_rl17_org_protection\.sql$/)
    expect(sql).not.toMatch(/drop (table|column|function|view|trigger)/i)
    expect(sql).not.toMatch(/^(delete from|update public\.)/im)
  })
  it("the table: RLS on, no policy, no client grants, cascades with the account, unique per repository and run", () => {
    expect(sql).toContain("alter table public.repo_incidents enable row level security;")
    expect(sql).not.toMatch(/create policy/i)
    expect(sql).toContain("revoke all on table public.repo_incidents from public, anon, authenticated;")
    expect(sql).toContain("grant select, insert, update, delete on table public.repo_incidents to service_role;")
    expect(sql).toContain("references public.users(id) on delete cascade")
    expect(sql).toContain("unique (repo_id, run_id)")
    expect(sql).toContain("'modified_grade'")
  })
  it("stores no payload, login or repository name", () => {
    const table = sql.slice(sql.indexOf("create table public.repo_incidents"), sql.indexOf("alter table public.repo_incidents enable"))
    expect(table).not.toMatch(/payload|login|full_name|\brepo text|repo_name/i)
  })
  it("the new columns of sprint_runs are nullable timestamps", () => {
    for (const c of ["access_revoked_at", "archived_at", "unarchived_at"]) expect(sql).toContain(`alter table public.sprint_runs add column ${c} timestamptz;`)
  })
  it("both functions: security invoker, empty search_path, only service_role may run them", () => {
    expect([...sql.matchAll(/create function (public\.\w+)\(/g)].map((m) => m[1])).toEqual(["public.repo_incident_record", "public.repo_incidents_redact_expired"])
    expect([...sql.matchAll(/^security invoker$/gm)]).toHaveLength(2)
    expect([...sql.matchAll(/set search_path = ''/g)]).toHaveLength(2)
    expect([...sql.matchAll(/revoke all on function[^;]*from public, anon, authenticated;/g)]).toHaveLength(2)
    expect([...sql.matchAll(/grant execute on function[^;]*to service_role;/g)]).toHaveLength(2)
  })
})
