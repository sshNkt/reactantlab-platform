import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = readdirSync(dir).find((f) => f.endsWith("_init.sql"))!
const sql = readFileSync(join(dir, file), "utf8")

const CONTENT = ["projects", "sprints", "tickets", "personas"]
const PROGRESS = ["users", "sprint_runs", "ticket_runs", "reviews", "standups", "chat_messages", "memories"]
const ALL = [...CONTENT, ...PROGRESS]
const policies = [...sql.matchAll(/create policy\s+"?[\w]+"?\s+on\s+public\.(\w+)\s+for\s+(\w+)/gi)].map((m) => ({
  table: m[1],
  op: m[2].toLowerCase(),
}))

describe("init migration", () => {
  it("creates exactly 11 tables", () => {
    const created = [...sql.matchAll(/create table public\.(\w+)/gi)].map((m) => m[1]).sort()
    expect(created).toEqual([...ALL].sort())
  })

  it.each(ALL)("enables RLS on %s", (t) => {
    expect(sql).toMatch(new RegExp(`alter table public\\.${t} enable row level security`, "i"))
  })

  it("has only select policies", () => {
    expect(policies.length).toBe(PROGRESS.length)
    expect(policies.every((p) => p.op === "select")).toBe(true)
    expect(sql).not.toMatch(/for\s+(insert|update|delete|all)\b/i)
  })

  it.each(CONTENT)("has no policies on content table %s", (t) => {
    expect(policies.some((p) => p.table === t)).toBe(false)
  })

  it("filters deleted memories", () => {
    expect(sql).toMatch(/memories_select_own[\s\S]*?deleted_at is null/)
  })

  it("revokes anon and authenticated writes", () => {
    expect(sql).toMatch(/revoke all on table[\s\S]*?from anon, authenticated/i)
  })
})

describe("default privileges migration", () => {
  const f = readdirSync(dir).find((n) => n.endsWith("_default_privileges.sql"))
  const body = f ? readFileSync(join(dir, f), "utf8") : ""

  it("exists and sorts after init", () => {
    expect(f).toBeDefined()
    expect(f! > file).toBe(true)
  })

  it.each(["tables", "sequences", "functions"])("revokes default %s privileges from anon and authenticated", (kind) => {
    expect(body).toMatch(
      new RegExp(
        `alter default privileges for role postgres in schema public revoke all on ${kind} from anon, authenticated;`,
        "i"
      )
    )
  })

  it("revokes default execute on functions from PUBLIC globally", () => {
    expect(body).toMatch(/alter default privileges for role postgres revoke execute on functions from public;/i)
  })

  it("does not use the ineffective per-schema PUBLIC revoke", () => {
    expect(body).not.toMatch(/in schema public[^;]*revoke execute on functions from public/i)
  })
})
