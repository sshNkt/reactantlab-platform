import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261122120000_ticket_branch_heads.sql"), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")

describe("ticket_record_branch_head migration", () => {
  it("merges one branch into branch_heads in a single update, only when the sha differs", () => {
    expect(sql).toMatch(/set branch_heads = branch_heads \|\| jsonb_build_object\(p_branch, p_sha\)/)
    expect(sql).toMatch(/\(branch_heads ->> p_branch\) is distinct from p_sha/)
    expect(sql).toMatch(/jsonb_build_object\('changed', found\)/)
  })
  it("p_sha null removes the key, only when it is there", () => {
    expect(sql).toMatch(/set branch_heads = branch_heads - p_branch/)
    expect(sql).toMatch(/and branch_heads \? p_branch;/)
  })
  it("rejects a branch name above 255 characters and a sha that is not a git object id", () => {
    expect(sql).toMatch(/char_length\(p_branch\) not between 1 and 255/)
    expect(sql).toContain("p_sha !~ '^[0-9a-f]{40}([0-9a-f]{24})?$'")
  })
  it("checks input, security invoker, empty search_path, execute only for service_role", () => {
    expect(sql).toMatch(/raise exception 'ticket_record_branch_head: bad input'/)
    expect(sql).toMatch(/security invoker/)
    expect(sql).toMatch(/set search_path = ''/)
    expect(sql).not.toMatch(/security definer/i)
    expect(sql).toMatch(/^revoke all on function public\.ticket_record_branch_head\(uuid, text, text\) from public, anon, authenticated;$/m)
    expect(sql).toMatch(/^grant execute on function public\.ticket_record_branch_head\(uuid, text, text\) to service_role;$/m)
  })
})
