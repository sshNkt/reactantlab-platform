import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const blocksFile = "20261204120000_rl30_ticket_blocks.sql"
const scopeFile = "20261204130000_rl30_ticket_scope.sql"
const blocks = readFileSync(join(dir, blocksFile), "utf8")
const scope = readFileSync(join(dir, scopeFile), "utf8")

describe("rl30 migrations", () => {
  it("come after every earlier migration, in this order", () => {
    const others = readdirSync(dir).filter((f) => f !== blocksFile && f !== scopeFile && !f.includes("rl25") && !f.includes("rl16") && !f.includes("rl46") && !f.includes("rl41") && !f.includes("rl18") && !f.includes("rl40") && !f.includes("rl17"))
    expect(others.every((f) => f < blocksFile)).toBe(true)
    expect(blocksFile < scopeFile).toBe(true)
  })

  it("ticket_blocks: three reasons, one row per (ticket run, head, reason), paths only", () => {
    expect(blocks).toMatch(/reason text not null check \(reason in \('tests_or_ci_modified', 'secret_in_code', 'diff_outside_ticket'\)\)/)
    expect(blocks).toMatch(/unique \(ticket_run_id, head_sha, reason\)/)
    expect(blocks).toMatch(/paths text\[\] not null/)
  })

  it("is insert only for the server; the user reads own rows only", () => {
    expect(blocks).toMatch(/alter table public\.ticket_blocks enable row level security/)
    expect(blocks).toMatch(/using \(\(select auth\.uid\(\)\) = user_id\)/)
    expect(blocks).toMatch(/grant select, insert on table public\.ticket_blocks to service_role/)
    expect(blocks).not.toMatch(/grant [^;]*(update|delete)[^;]*ticket_blocks/)
    expect(blocks).not.toMatch(/grant [^;]*insert[^;]*to authenticated/)
  })

  it("moves the old tests-or-CI blocks from reviews, idempotently, without paths", () => {
    expect(blocks).toMatch(/where r\.block_reason = 'tests_or_ci_modified'/)
    expect(blocks).toMatch(/on conflict \(ticket_run_id, head_sha, reason\) do nothing/)
  })

  it("scope: masks and the limit as columns, values per ticket code, SLOT-202 without masks", () => {
    expect(scope).toMatch(/add column scope_paths text\[\]/)
    expect(scope).toMatch(/add column outside_limit integer not null default 3/)
    for (const code of ["SLOT-101", "SLOT-102", "SLOT-103", "SLOT-201", "SLOT-203"]) expect(scope).toContain(`'${code}', array[`)
    expect(scope).toMatch(/'SLOT-202', null::text\[\], 3/)
    expect(scope).toContain("'app/api/availability/**'")
  })
})
