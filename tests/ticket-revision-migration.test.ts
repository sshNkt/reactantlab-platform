import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261123120000_ticket_revision.sql"), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")
const body = (name: string) => sql.slice(sql.search(new RegExp(`create (?:or replace )?function ${name.replace(".", "\\.")}\\(`))).split(/\n\$\$;/)[0]

describe("ticket revision migration", () => {
  it("adds the revision and the no_report position", () => {
    expect(sql).toMatch(/add column revision bigint not null default 0;/)
    expect(sql).toMatch(/add column no_report_run_id bigint;/)
    expect(sql).toMatch(/add column no_report_run_attempt integer;/)
  })
  it("a BEFORE UPDATE row trigger moves the revision from the old row", () => {
    expect(sql).toMatch(/create function private\.ticket_runs_bump_revision\(\) returns trigger/)
    expect(sql).toMatch(/new\.revision := old\.revision \+ 1;/)
    expect(sql).toMatch(/before update on public\.ticket_runs\s+for each row execute function private\.ticket_runs_bump_revision\(\);/)
  })
  it("the old signatures with p_reread are dropped, the new ones take p_expected_revision", () => {
    expect(sql).toContain("drop function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, boolean);")
    expect(sql).toContain("drop function public.ticket_unlink_pr(uuid, integer, timestamptz, boolean);")
    expect(sql).not.toMatch(/p_reread/)
    expect(body("public.ticket_link_pr")).toMatch(/p_expected_revision bigint default null/)
    expect(body("public.ticket_unlink_pr")).toMatch(/p_expected_revision bigint default null/)
  })
  it("same-second writes need the revision of the conflict under the lock; the conflict answers with it; older is stale first", () => {
    const link = body("public.ticket_link_pr")
    expect(link).toMatch(/p_expected_revision is distinct from v\.revision then 'same_time_conflict'/)
    expect(link).toContain("jsonb_build_object('revision', v.revision)")
    expect(link.indexOf("'stale'")).toBeLessThan(link.indexOf("'same_time_conflict'"))
    const unlink = body("public.ticket_unlink_pr")
    expect(unlink).toMatch(/p_observed_at = v_seen and p_expected_revision is distinct from v\.revision/)
    expect(unlink).toContain("'revision', v.revision")
    expect(unlink.indexOf("'stale'")).toBeLessThan(unlink.indexOf("'same_time_conflict'"))
  })
  it("bad input before the lock, lock order unchanged", () => {
    for (const n of ["ticket_link_pr", "ticket_unlink_pr", "ticket_apply_run"]) {
      const b = body(`public.${n}`)
      expect(b, n).toContain(`raise exception '${n}: bad input'`)
      expect(b.indexOf("bad input"), n).toBeLessThan(b.indexOf("private.lock_ticket_run("))
    }
    expect(body("public.ticket_link_pr")).toMatch(/p_expected_revision < 0/)
    expect(body("public.ticket_apply_run")).toContain("ticket_apply_run: bad no_report")
    expect(body("public.ticket_apply_run").indexOf("bad no_report")).toBeLessThan(body("public.ticket_apply_run").indexOf("private.lock_ticket_run("))
  })
  it("a no_report is recognised by its result, has its own position and never touches last_run_*", () => {
    const b = body("public.ticket_apply_run")
    expect(b).toMatch(/p_result ->> 'error_kind' = 'no_report' and p_result ->> 'block_reason' is null/)
    const confirmed = b.slice(b.indexOf("if v_no_report then\n    if"))
    const noReport = confirmed.slice(0, confirmed.indexOf("return jsonb_build_object('outcome', 'applied');"))
    expect(noReport).toContain("no_report_run_id = p_run_id")
    expect(noReport).toContain("attempts = attempts + 1")
    expect(noReport).not.toMatch(/last_run_id\s*=|last_run_attempt\s*=/)
    // the guard runs under the lock: a result of this PR and head that is not a no_report is kept
    expect(noReport).toMatch(/v\.tests_result ->> 'head_sha' = p_head_sha[\s\S]*v\.tests_result -> 'pr_number' = to_jsonb\(p_pr\)[\s\S]*not coalesce/)
    // the confirmed path never reads the no_report position
    const confirmedPath = b.slice(b.indexOf("return jsonb_build_object('outcome', 'applied');\n  end if;") + 10)
    expect(confirmedPath).not.toContain("no_report_run_id")
  })
  it("security invoker, empty search_path, execute only for service_role", () => {
    expect(sql).not.toMatch(/security definer/i)
    expect(sql.match(/security invoker/g)).toHaveLength(4)
    expect(sql.match(/set search_path = ''/g)).toHaveLength(4)
    expect(sql.match(/^revoke all on function .* from public, anon, authenticated;$/gm)).toHaveLength(4)
    expect(sql.match(/^grant execute on function .* to service_role;$/gm)).toHaveLength(3)
    expect(sql).not.toMatch(/to (public|anon|authenticated)/)
  })
  it("moves the no_report run of existing rows to its own position", () => {
    expect(sql).toMatch(/set no_report_run_id = last_run_id,\s+no_report_run_attempt = last_run_attempt,\s+last_run_id = null,\s+last_run_attempt = null/)
  })
})
