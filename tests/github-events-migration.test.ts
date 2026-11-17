import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261117140000_github_events_and_start.sql"), "utf8")

describe("github_events migration", () => {
  it("locks the table to the server", () => {
    expect(sql).toMatch(/delivery_id text not null unique/)
    expect(sql).toMatch(/alter table public\.github_events enable row level security/)
    expect(sql).toMatch(/revoke all on table public\.github_events from anon, authenticated/)
    expect(sql).not.toMatch(/create policy/i)
  })
  it("makes the sprint start idempotent", () => {
    expect(sql).toMatch(/unique \(user_id, sprint_id\)/)
  })
})

describe("repository identity in the migration", () => {
  it("allows a second run on the same repository for the same user (sprint 2)", () => {
    expect(sql).toMatch(/add column repo_id bigint/)
    expect(sql).not.toMatch(/unique index[^;]*\(repo\)/i)
    expect(sql).not.toMatch(/unique index[^;]*\(repo_id\)/i)
  })
  it("keeps one repository per user with a trigger", () => {
    expect(sql).toMatch(/r\.user_id <> new\.user_id/)
    expect(sql).toMatch(/errcode = 'unique_violation'/)
  })
  it("adds the expired invite status", () => {
    expect(sql).toMatch(/invite_status in \('pending', 'accepted', 'expired'\)/)
  })
})

describe("migration review fixes", () => {
  it("uses non-overlapping advisory lock keys", () => {
    expect(sql).toMatch(/hashtext\('repo:' \|\| lower\(new\.repo\)\)/)
    expect(sql).toMatch(/hashtext\('repo_id:' \|\| new\.repo_id::text\)/)
  })
  it("indexes lower(repo) and adds invite timestamps", () => {
    expect(sql).toMatch(/on public\.sprint_runs \(lower\(repo\)\)/)
    expect(sql).toMatch(/add column invited_at timestamptz/)
    expect(sql).toMatch(/add column invite_checked_at timestamptz/)
  })
})
