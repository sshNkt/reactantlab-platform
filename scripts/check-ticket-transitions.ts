// Check of the ticket transition functions (supabase/migrations/20261119120000_ticket_transitions.sql, 20261119150000_ticket_observed_state.sql, 20261123120000_ticket_revision.sql) on the dev database
// from .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).
// Run after the migration is applied: node scripts/check-ticket-transitions.ts
// Parallel RPCs over HTTP may or may not overlap in the database; the checks hold for every order, so a PASS is
// "no ordering broke the invariant", not proof that the calls overlapped.
// Only the host is printed, never keys. Every scenario creates its own temporary auth user (random id); the users are
// deleted in finally (cascade removes users, sprint runs, ticket runs, activity). The seeded sprint 1 and its tickets are only read.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(url, requireEnv("SUPABASE_SECRET_KEY"), opts);
const anon = createClient(url, requireEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), opts);
console.log("database host:", new URL(url).host);

const SPRINT_ID = "00000000-0000-4000-8000-000000000011";
const TICKETS = ["00000000-0000-4000-8000-000000000101", "00000000-0000-4000-8000-000000000102", "00000000-0000-4000-8000-000000000103"];
const REPO_URL = "https://github.com/check-org/check-repo";
const createdUsers: string[] = [];
let failed = false;
const report = (ok: boolean, name: string, detail: string) => {
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};
const must = <T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  if (r.data === null || r.data === undefined) throw new Error(`${what}: no data`);
  return r.data;
};

type Row = Record<string, unknown>;
/** A sprint run of a fresh user with three ticket runs in the given statuses (+ extra columns per ticket). */
async function scenario(statuses: string[], extra: Row[] = []) {
  const created = await db.auth.admin.createUser({ email: `rl-check-${randomUUID()}@example.invalid`, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser: ${created.error?.message}`);
  const userId = created.data.user.id;
  createdUsers.push(userId);
  must(
    await db.from("users").insert({ id: userId, github_id: Math.floor(Math.random() * 1e12) + 1e12, github_login: `rl-check-${userId.slice(0, 8)}` }).select("id").single(),
    "users insert",
  );
  const run = must(await db.from("sprint_runs").insert({ user_id: userId, sprint_id: SPRINT_ID }).select("id").single(), "sprint_runs insert");
  const rows = must(
    await db
      .from("ticket_runs")
      .insert(TICKETS.map((ticket_id, i) => ({ user_id: userId, sprint_run_id: run.id, ticket_id, status: statuses[i], ...(extra[i] ?? {}) })), { defaultToNull: false })
      .select("id, ticket_id"),
    "ticket_runs insert",
  );
  const ids = TICKETS.map((t) => rows.find((r) => r.ticket_id === t)!.id as string);
  return { userId, sprintRunId: run.id as string, ids };
}
const ticket = async (id: string) => must(await db.from("ticket_runs").select("*").eq("id", id).single(), "ticket_runs select") as Row;
const observedMs = (row: Row, pr: number) => Date.parse((row.pr_observed as Record<string, string>)[String(pr)]);
const activity = async (sprintRunId: string, kind: string) =>
  must(await db.from("activity").select("id").eq("sprint_run_id", sprintRunId).eq("kind", kind), "activity select").length;
const passed = (pr: number, head: string, code: string) => ({
  version: 1, status: "passed", error_kind: null, block_reason: null, passed: 1, total: 1, head_sha: head, pr_number: pr, ticket: code,
  run: { id: 1, attempt: 1, url: null, completed_at: new Date().toISOString() }, criteria: [],
});

const failedResult = (code: string) => ({
  version: 1, status: "failed", error_kind: null, block_reason: null, passed: 1, total: 2, head_sha: "h1", ticket: code,
  run: { id: 50, attempt: 1, url: null, completed_at: new Date().toISOString() }, criteria: [],
});
const noReportResult = (code: string) => ({
  version: 1, status: "error", error_kind: "no_report", block_reason: null, passed: 0, total: 0, head_sha: "h1", ticket: code,
  run: { id: 90, attempt: 1, url: null, completed_at: new Date().toISOString() }, criteria: [],
});

try {
  // a) two parallel merges of the last ticket: one closing, one `merged` row, one `sprint_done`
  {
    const s = await scenario(["done", "done", "in_progress"], [{}, {}, { pr_number: 3, head_sha: "sha3", tests_result: passed(3, "sha3", "SLOT-103"), last_run_id: 1, last_run_attempt: 1, attempts: 1 }]);
    const call = () => db.rpc("ticket_merge", { p_ticket_run_id: s.ids[2], p_pr: 3, p_head_sha: "sha3", p_merged_at: new Date().toISOString(), p_repo_url: REPO_URL, p_observed_at: new Date().toISOString() });
    const results = await Promise.all([call(), call()]);
    const errors = results.map((r) => r.error?.message).filter(Boolean);
    const outcomes = results.map((r) => (r.data as { result?: string } | null)?.result);
    const run = must(await db.from("sprint_runs").select("current_day, completed_at").eq("id", s.sprintRunId).single(), "sprint_runs select");
    const merged = await activity(s.sprintRunId, "merged");
    const done = await activity(s.sprintRunId, "sprint_done");
    report(
      errors.length === 0 && outcomes.filter((o) => o === "done").length === 1 && outcomes.filter((o) => o === "already_done").length === 1 &&
        merged === 1 && done === 1 && run.completed_at !== null && run.current_day === 3 && (await ticket(s.ids[2])).status === "done",
      "a) parallel ticket_merge",
      errors.length ? `rpc error: ${errors.join("; ")}` : `outcomes=${outcomes.join(",")}, merged rows=${merged}, sprint_done rows=${done}, completed=${run.completed_at !== null}`,
    );
  }

  // b) a grade run of PR #1 against linking PR #2 (any order): the result never sticks to PR #2
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1" }]);
    const [applied, linked] = await Promise.all([
      db.rpc("ticket_apply_run", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_run_id: 5, p_attempt: 1, p_result: passed(1, "h1", "SLOT-101"), p_status: "in_review", p_block: false }),
      db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 2, p_head_sha: "h2", p_base: "main", p_pr_branch: "slot-101-b", p_mode: "newer", p_observed_at: new Date().toISOString() }),
    ]);
    const row = await ticket(s.ids[0]);
    const result = row.tests_result as { pr_number?: number } | null;
    const outcome = (applied.data as { outcome?: string } | null)?.outcome;
    report(
      !applied.error && !linked.error && (linked.data as { linked?: boolean } | null)?.linked === true &&
        row.pr_number === 2 && row.head_sha === "h2" && row.status === "in_progress" && (result === null || result.pr_number === 1) &&
        (outcome === "stale" ? result === null : outcome === "applied"),
      "b) ticket_apply_run vs ticket_link_pr",
      applied.error || linked.error ? `rpc error: ${(applied.error ?? linked.error)?.message}` : `apply=${outcome}, pr=${row.pr_number}, status=${row.status}, result pr=${result === null ? "none" : result.pr_number}`,
    );
  }

  // c) a PR into another base is not linked
  {
    const s = await scenario(["open", "locked", "locked"]);
    const r = await db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_base: "develop", p_pr_branch: "b", p_mode: "keep", p_observed_at: new Date().toISOString() });
    const row = await ticket(s.ids[0]);
    report(!r.error && (r.data as { linked?: boolean } | null)?.linked === false && row.pr_number === null && row.status === "open", "c) base is not main", r.error ? `rpc error: ${r.error.message}` : `linked=${(r.data as { linked?: boolean }).linked}, pr=${row.pr_number}, status=${row.status}`);
    const ok = await db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_base: "main", p_pr_branch: "b", p_mode: "keep", p_observed_at: new Date().toISOString() });
    const after = await ticket(s.ids[0]);
    report(!ok.error && (ok.data as { linked?: boolean } | null)?.linked === true && after.pr_number === 1 && after.status === "in_progress", "c2) base main links, open -> in_progress", `pr=${after.pr_number}, status=${after.status}`);
  }

  // d) done without advance: sprint_settle opens the next ticket
  {
    const s = await scenario(["done", "locked", "locked"]);
    const r = await db.rpc("sprint_settle", { p_sprint_run_id: s.sprintRunId });
    const next = await ticket(s.ids[1]);
    const run = must(await db.from("sprint_runs").select("current_day").eq("id", s.sprintRunId).single(), "sprint_runs select");
    report(!r.error && next.status === "open" && (await ticket(s.ids[2])).status === "locked" && run.current_day === 2, "d) sprint_settle", r.error ? `rpc error: ${r.error.message}` : `next=${next.status}, day=${run.current_day}`);
  }

  // e) the functions are closed to the publishable (anon) key
  {
    const s = await scenario(["in_progress", "locked", "locked"]);
    const calls = await Promise.all([
      anon.rpc("ticket_merge", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h", p_merged_at: new Date().toISOString(), p_repo_url: REPO_URL, p_observed_at: new Date().toISOString() }),
      anon.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h", p_base: "main", p_pr_branch: "b", p_mode: "keep", p_observed_at: new Date().toISOString() }),
      anon.rpc("sprint_settle", { p_sprint_run_id: s.sprintRunId }),
    ]);
    const row = await ticket(s.ids[0]);
    report(calls.every((c) => c.error !== null) && row.pr_number === null && row.status === "in_progress", "e) anon key is refused", `errors=${calls.map((c) => c.error?.code ?? "none").join(",")}, ticket unchanged=${row.pr_number === null}`);
  }
  // f) a late pass of a merged PR against linking a new PR (any order): either done, or the new PR with merged_* cleared, never a mix
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ merged_pr_number: 1, merged_head_sha: "h1" }]);
    const [applied, linked] = await Promise.all([
      db.rpc("ticket_apply_merged_run", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_pr_branch: "slot-101-a", p_run_id: 5, p_attempt: 1, p_result: passed(1, "h1", "SLOT-101"), p_merged_at: new Date().toISOString(), p_repo_url: REPO_URL, p_tests_url: null }),
      db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 2, p_head_sha: "h2", p_base: "main", p_pr_branch: "slot-101-b", p_mode: "newer", p_observed_at: new Date().toISOString() }),
    ]);
    const row = await ticket(s.ids[0]);
    const outcome = (applied.data as { outcome?: string } | null)?.outcome;
    const closed = row.status === "done" && row.pr_number === 1 && row.merged_pr_number === null && outcome === "done" && (linked.data as { linked?: boolean } | null)?.linked === false;
    const relinked = row.status === "in_progress" && row.pr_number === 2 && row.head_sha === "h2" && row.merged_pr_number === null && row.merged_head_sha === null && row.tests_result === null && row.attempts === 0 && outcome === "stale";
    report(!applied.error && !linked.error && (closed || relinked), "f) ticket_apply_merged_run vs ticket_link_pr", applied.error || linked.error ? `rpc error: ${(applied.error ?? linked.error)?.message}` : `apply=${outcome}, status=${row.status}, pr=${row.pr_number}, merged_pr=${row.merged_pr_number}`);
  }

  // g) three transitions on one sprint at once (merge of ticket 1, grade run of ticket 2, sprint_settle): no deadlock, consistent result
  {
    const s = await scenario(
      ["in_progress", "in_progress", "locked"],
      [{ pr_number: 1, head_sha: "h1", tests_result: passed(1, "h1", "SLOT-101"), last_run_id: 1, last_run_attempt: 1, attempts: 1 }, { pr_number: 2, head_sha: "h2" }],
    );
    const results = await Promise.all([
      db.rpc("ticket_merge", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_merged_at: new Date().toISOString(), p_repo_url: REPO_URL, p_observed_at: new Date().toISOString() }),
      db.rpc("ticket_apply_run", { p_ticket_run_id: s.ids[1], p_pr: 2, p_head_sha: "h2", p_run_id: 6, p_attempt: 1, p_result: passed(2, "h2", "SLOT-102"), p_status: "in_review", p_block: false }),
      db.rpc("sprint_settle", { p_sprint_run_id: s.sprintRunId }),
    ]);
    const codes = results.map((r) => r.error?.code ?? r.error?.message).filter(Boolean);
    const a = await ticket(s.ids[0]);
    const b = await ticket(s.ids[1]);
    const run = must(await db.from("sprint_runs").select("current_day, completed_at").eq("id", s.sprintRunId).single(), "sprint_runs select");
    const merged = await activity(s.sprintRunId, "merged");
    report(
      codes.length === 0 && a.status === "done" && b.status === "in_review" && (b.tests_result as { pr_number?: number }).pr_number === 2 && b.attempts === 1 &&
        merged === 1 && run.current_day === 2 && run.completed_at === null && (await ticket(s.ids[2])).status === "locked",
      "g) merge + apply_run + sprint_settle at once",
      codes.length ? `errors=${codes.join(",")} (40P01 = deadlock)` : `ticket1=${a.status}, ticket2=${b.status}, merged rows=${merged}, day=${run.current_day}`,
    );
  }

  // h) merge against a grade run of the same ticket (any order): done with the old pass, or a failed report counted and the merge unpassed
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1", tests_result: passed(1, "h1", "SLOT-101"), last_run_id: 1, last_run_attempt: 1, attempts: 1 }]);
    const failedResult = { ...passed(1, "h1", "SLOT-101"), status: "failed", passed: 0, run: { id: 9, attempt: 1, url: null, completed_at: new Date().toISOString() } };
    const [merge, apply] = await Promise.all([
      db.rpc("ticket_merge", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_merged_at: new Date().toISOString(), p_repo_url: REPO_URL, p_observed_at: new Date().toISOString() }),
      db.rpc("ticket_apply_run", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_run_id: 9, p_attempt: 1, p_result: failedResult, p_status: "in_progress", p_block: false }),
    ]);
    const row = await ticket(s.ids[0]);
    const mergeResult = (merge.data as { result?: string } | null)?.result;
    const applyOutcome = (apply.data as { outcome?: string } | null)?.outcome;
    const unpassed = await activity(s.sprintRunId, "merged_unpassed");
    const mergedRows = await activity(s.sprintRunId, "merged");
    const closed = mergeResult === "done" && applyOutcome === "stale" && row.status === "done" && row.attempts === 1 && mergedRows === 1 && unpassed === 0;
    const rejected = mergeResult === "unpassed" && applyOutcome === "applied" && row.status === "in_progress" && row.merged_pr_number === 1 && row.attempts === 2 && mergedRows === 0 && unpassed === 1;
    report(!merge.error && !apply.error && (closed || rejected), "h) ticket_merge vs ticket_apply_run", merge.error || apply.error ? `rpc error: ${(merge.error ?? apply.error)?.message}` : `merge=${mergeResult}, apply=${applyOutcome}, status=${row.status}, attempts=${row.attempts}`);
  }

  // i) invalid input is refused with an error and changes nothing
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1" }]);
    const now = new Date().toISOString();
    const calls = await Promise.all([
      db.rpc("ticket_apply_run", { p_ticket_run_id: s.ids[0], p_pr: 0, p_head_sha: "h1", p_run_id: 5, p_attempt: 1, p_result: passed(1, "h1", "SLOT-101"), p_status: "in_review", p_block: false }),
      db.rpc("ticket_apply_run", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_run_id: 5, p_attempt: 0, p_result: passed(1, "h1", "SLOT-101"), p_status: "in_review", p_block: false }),
      db.rpc("ticket_merge", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "", p_merged_at: now, p_repo_url: REPO_URL, p_observed_at: new Date().toISOString() }),
      db.rpc("ticket_unlink_pr", { p_ticket_run_id: null, p_pr: 1, p_observed_at: new Date().toISOString() }),
      db.rpc("sprint_settle", { p_sprint_run_id: null }),
      db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 0, p_head_sha: "h9", p_base: "main", p_pr_branch: "b", p_mode: "keep", p_observed_at: new Date().toISOString() }),
      db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 2, p_head_sha: "h9", p_base: "main", p_pr_branch: "b", p_mode: "force", p_observed_at: new Date().toISOString() }),
      db.rpc("ticket_apply_merged_run", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_pr_branch: null, p_run_id: 0, p_attempt: 1, p_result: passed(1, "h1", "SLOT-101"), p_merged_at: now, p_repo_url: REPO_URL, p_tests_url: null }),
    ]);
    const row = await ticket(s.ids[0]);
    report(
      calls.every((c) => c.error !== null && /bad input/.test(c.error.message)) && row.pr_number === 1 && row.head_sha === "h1" && row.status === "in_progress" && row.attempts === 0,
      "i) invalid input is refused",
      `errors=${calls.map((c) => (c.error ? (/bad input/.test(c.error.message) ? "bad input" : c.error.message) : "none")).join(" | ")}, ticket unchanged=${row.pr_number === 1 && row.attempts === 0}`,
    );
  }

  // j) two ticket_link_pr of one PR in parallel, snapshots (t1, sha1) and (t2, sha2), t1 < t2: the result is (t2, sha2) in either order
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h0" }]);
    const t1 = "2027-01-12T10:00:01.000Z";
    const t2 = "2027-01-12T10:00:02.000Z";
    const link = (sha: string, t: string) => db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: sha, p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t });
    const results = await Promise.all([link("sha1", t1), link("sha2", t2)]);
    const row = await ticket(s.ids[0]);
    const refused = results.map((r) => (r.data as { reason?: string } | null)?.reason ?? "linked");
    report(
      results.every((r) => !r.error) && row.head_sha === "sha2" && observedMs(row, 1) === Date.parse(t2) && refused.every((x) => x === "linked" || x === "stale"),
      "j) parallel ticket_link_pr, older snapshot never wins",
      results.find((r) => r.error) ? `rpc error: ${results.find((r) => r.error)?.error?.message}` : `outcomes=${refused.join(",")}, head=${row.head_sha}, observed=${JSON.stringify(row.pr_observed)}`,
    );
  }

  // k) unlink by a closed snapshot (t1) in parallel with link by an open one (t2 > t1): the PR stays linked (the open one is newer)
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h0", pr_observed: { "1": "2027-01-12T10:00:00.000Z" } }]);
    const t1 = "2027-01-12T10:00:01.000Z";
    const t2 = "2027-01-12T10:00:02.000Z";
    const [unlinked, linked] = await Promise.all([
      db.rpc("ticket_unlink_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_observed_at: t1 }),
      db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h2", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t2 }),
    ]);
    const row = await ticket(s.ids[0]);
    report(
      !unlinked.error && !linked.error && row.pr_number === 1 && row.head_sha === "h2" && row.status === "in_progress" && observedMs(row, 1) === Date.parse(t2),
      "k) closed (t1) vs open (t2) in parallel: stays linked",
      unlinked.error || linked.error ? `rpc error: ${(unlinked.error ?? linked.error)?.message}` : `unlink=${JSON.stringify(unlinked.data)}, pr=${row.pr_number}, head=${row.head_sha}`,
    );
    // and in sequence: an open snapshot older than the closed one does not bind the PR again
    const s2 = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h0", pr_observed: { "1": "2027-01-12T10:00:00.000Z" } }]);
    const un = await db.rpc("ticket_unlink_pr", { p_ticket_run_id: s2.ids[0], p_pr: 1, p_observed_at: t2 });
    const old = await db.rpc("ticket_link_pr", { p_ticket_run_id: s2.ids[0], p_pr: 1, p_head_sha: "h1", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t1 });
    const after = await ticket(s2.ids[0]);
    report(
      !un.error && !old.error && (un.data as { unlinked?: boolean }).unlinked === true && (old.data as { reason?: string }).reason === "stale" && after.pr_number === null,
      "k2) open (t1) after closed (t2): stale, not bound",
      `unlink=${JSON.stringify(un.data)}, link=${JSON.stringify(old.data)}, pr=${after.pr_number}`,
    );
  }

  // l) equal time, another head sha: same_time_conflict, nothing changes (link and unlink)
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1", pr_observed: { "1": "2027-01-12T10:00:01.000Z" } }]);
    const t = "2027-01-12T10:00:01.000Z";
    const linked = await db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h2", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t });
    const unlinked = await db.rpc("ticket_unlink_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_observed_at: t });
    const same = await db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t });
    const row = await ticket(s.ids[0]);
    report(
      !linked.error && !unlinked.error && !same.error &&
        (linked.data as { reason?: string }).reason === "same_time_conflict" && (unlinked.data as { reason?: string }).reason === "same_time_conflict" &&
        (same.data as { linked?: boolean }).linked === true && row.pr_number === 1 && row.head_sha === "h1",
      "l) same time, other state: same_time_conflict; same state: idempotent",
      `link=${JSON.stringify(linked.data)}, unlink=${JSON.stringify(unlinked.data)}, same=${JSON.stringify(same.data)}, head=${row.head_sha}`,
    );
  }

  // l2) the same second, another head: the write is allowed only with the revision the conflict reported
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1", pr_observed: { "1": "2027-01-12T10:00:01.000Z" } }]);
    const t = "2027-01-12T10:00:01.000Z";
    const args = { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h2", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t };
    const without = await db.rpc("ticket_link_pr", args);
    const mid = await ticket(s.ids[0]);
    const revision = (without.data as { revision?: number }).revision;
    const wrong = await db.rpc("ticket_link_pr", { ...args, p_expected_revision: (revision ?? 0) + 1 });
    const withRevision = await db.rpc("ticket_link_pr", { ...args, p_expected_revision: revision });
    const older = await db.rpc("ticket_link_pr", { ...args, p_head_sha: "h3", p_observed_at: "2027-01-12T10:00:00.000Z", p_expected_revision: (await ticket(s.ids[0])).revision });
    const row = await ticket(s.ids[0]);
    report(
      !without.error && !wrong.error && !withRevision.error && !older.error && (without.data as { reason?: string }).reason === "same_time_conflict" && revision === mid.revision &&
        (wrong.data as { reason?: string }).reason === "same_time_conflict" && mid.head_sha === "h1" &&
        (withRevision.data as { linked?: boolean }).linked === true && (older.data as { reason?: string }).reason === "stale" && row.head_sha === "h2",
      "l2) same second: the conflict reports the revision; only that revision writes; older is stale even with it",
      `without=${JSON.stringify(without.data)}, wrong=${JSON.stringify(wrong.data)}, withRevision=${JSON.stringify(withRevision.data)}, older=${JSON.stringify(older.data)}, head=${row.head_sha}`,
    );
  }

  // l3) the same second, the PR recorded as unlinked: an open snapshot conflicts without the revision, binds with it
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_observed: { "1": "2027-01-12T10:00:02.000Z" } }]);
    const args = { p_ticket_run_id: s.ids[0], p_pr: 1, p_head_sha: "h1", p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: "2027-01-12T10:00:02.000Z" };
    const without = await db.rpc("ticket_link_pr", args);
    const mid = await ticket(s.ids[0]);
    const withRevision = await db.rpc("ticket_link_pr", { ...args, p_expected_revision: (without.data as { revision?: number }).revision });
    const row = await ticket(s.ids[0]);
    report(
      !without.error && !withRevision.error && (without.data as { reason?: string }).reason === "same_time_conflict" && mid.pr_number === null &&
        (withRevision.data as { linked?: boolean }).linked === true && row.pr_number === 1,
      "l3) same second, PR not linked: conflict without the revision, binds with it",
      `without=${JSON.stringify(without.data)}, withRevision=${JSON.stringify(withRevision.data)}, pr=${row.pr_number}`,
    );
  }

  // p) revision race: A conflicts at r; B records a fresher snapshot of the same second (r+1); A's repeat at r is refused, with the new revision
  {
    const t = "2027-01-12T10:00:03.000Z";
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1", pr_observed: { "1": t } }]);
    const id = s.ids[0];
    const link = (head: string, expected?: number) =>
      db.rpc("ticket_link_pr", { p_ticket_run_id: id, p_pr: 1, p_head_sha: head, p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t, p_expected_revision: expected ?? null });
    const a1 = await link("h2");
    const r = (a1.data as { revision?: number }).revision;
    const b = await link("h3", r);
    const afterB = await ticket(id);
    const a2 = await link("h2", r);
    const afterA2 = await ticket(id);
    const a3 = await link("h2", (a2.data as { revision?: number }).revision);
    report(
      !a1.error && !b.error && !a2.error && !a3.error && typeof r === "number" && (a1.data as { reason?: string }).reason === "same_time_conflict" &&
        (b.data as { linked?: boolean }).linked === true && afterB.head_sha === "h3" && Number(afterB.revision) > r &&
        (a2.data as { reason?: string }).reason === "same_time_conflict" && (a2.data as { revision?: number }).revision === afterB.revision && afterA2.head_sha === "h3" &&
        (a3.data as { linked?: boolean }).linked === true,
      "p) revision race: A's repeat at the old revision is refused (new revision reported); B's snapshot stands; A may write after re-reading",
      `a1=${JSON.stringify(a1.data)}, b=${JSON.stringify(b.data)}, a2=${JSON.stringify(a2.data)}, a3=${JSON.stringify(a3.data)}, head after B/A2=${afterB.head_sha}/${afterA2.head_sha}`,
    );
    // two handlers hold the same revision and write in parallel: exactly one writes, the other conflicts
    const s2 = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1", pr_observed: { "1": t } }]);
    const id2 = s2.ids[0];
    const link2 = (head: string, expected: number) =>
      db.rpc("ticket_link_pr", { p_ticket_run_id: id2, p_pr: 1, p_head_sha: head, p_base: "main", p_pr_branch: "slot-101-a", p_mode: "keep", p_observed_at: t, p_expected_revision: expected });
    const rev = Number((await ticket(id2)).revision);
    const [pa, pb] = await Promise.all([link2("h2", rev), link2("h3", rev)]);
    const row = await ticket(id2);
    const linkedCount = [pa, pb].filter((x) => (x.data as { linked?: boolean }).linked === true).length;
    const winner = (pa.data as { linked?: boolean }).linked === true ? "h2" : "h3";
    report(
      !pa.error && !pb.error && linkedCount === 1 && row.head_sha === winner,
      "p2) two writers at the same revision in parallel: exactly one writes",
      `a=${JSON.stringify(pa.data)}, b=${JSON.stringify(pb.data)}, head=${row.head_sha}`,
    );
  }

  // q) a no_report run that is newer arrives before an older valid run of the same head: the valid run is counted
  {
    const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1" }]);
    const id = s.ids[0];
    const apply = (runId: number, result: Row) =>
      db.rpc("ticket_apply_run", { p_ticket_run_id: id, p_pr: 1, p_head_sha: "h1", p_run_id: runId, p_attempt: 1, p_result: result, p_status: "in_progress", p_block: false });
    const nr = noReportResult("SLOT-101");
    const blank = await apply(90, nr);
    const afterBlank = await ticket(id);
    const valid = await apply(50, failedResult("SLOT-101"));
    const afterValid = await ticket(id);
    const blankAgain = await apply(90, nr);
    const after = await ticket(id);
    const outcome = (r: { data: unknown }) => (r.data as { outcome?: string }).outcome;
    report(
      !blank.error && !valid.error && !blankAgain.error && outcome(blank) === "applied" && afterBlank.last_run_id === null && Number(afterBlank.no_report_run_id) === 90 && afterBlank.attempts === 1 &&
        outcome(valid) === "applied" && Number(afterValid.last_run_id) === 50 && (afterValid.tests_result as Row).status === "failed" && afterValid.attempts === 2 &&
        outcome(blankAgain) === "duplicate" && after.attempts === 2 && (after.tests_result as Row).status === "failed",
      "q) no_report (id 90) first, valid run (id 50) after: the valid run is counted; the repeat of the no_report is a duplicate",
      `blank=${JSON.stringify(blank.data)}, valid=${JSON.stringify(valid.data)}, again=${JSON.stringify(blankAgain.data)}, last_run=${after.last_run_id}, no_report=${after.no_report_run_id}, attempts=${after.attempts}`,
    );
  }

  // r) a no_report and a valid run of the same head in parallel: the valid result stays, in either order
  {
    for (const order of ["valid, no_report", "no_report, valid"]) {
      const s = await scenario(["in_progress", "locked", "locked"], [{ pr_number: 1, head_sha: "h1" }]);
      const id = s.ids[0];
      const apply = (runId: number, result: Row) =>
        db.rpc("ticket_apply_run", { p_ticket_run_id: id, p_pr: 1, p_head_sha: "h1", p_run_id: runId, p_attempt: 1, p_result: result, p_status: "in_progress", p_block: false });
      const calls = order === "valid, no_report" ? [apply(50, failedResult("SLOT-101")), apply(90, noReportResult("SLOT-101"))] : [apply(90, noReportResult("SLOT-101")), apply(50, failedResult("SLOT-101"))];
      const out = await Promise.all(calls);
      const row = await ticket(id);
      report(
        out.every((x) => !x.error) && (row.tests_result as Row).status === "failed" && Number(row.last_run_id) === 50,
        `r) parallel no_report and valid run (${order}): the valid result stays`,
        `out=${out.map((x) => JSON.stringify(x.data)).join(" ")}, status=${(row.tests_result as Row).status}, last_run=${row.last_run_id}, attempts=${row.attempts}`,
      );
    }
  }

  // n) observations are per PR: PR 5 closed, PR 6 linked and closed, then an older open snapshot of PR 5 does not bind it
  {
    const s = await scenario(["in_progress", "locked", "locked"]);
    const T = (n: number) => `2027-01-12T10:00:0${n}.000Z`;
    const link = (pr: number, t: string) => db.rpc("ticket_link_pr", { p_ticket_run_id: s.ids[0], p_pr: pr, p_head_sha: `h${pr}`, p_base: "main", p_pr_branch: `slot-101-${pr}`, p_mode: "newer", p_observed_at: t });
    const unlink = (pr: number, t: string) => db.rpc("ticket_unlink_pr", { p_ticket_run_id: s.ids[0], p_pr: pr, p_observed_at: t });
    const steps = [await link(5, T(1)), await unlink(5, T(3)), await link(6, T(4)), await unlink(6, T(6))];
    const late = await link(5, T(2));
    const row = await ticket(s.ids[0]);
    report(
      steps.every((r) => !r.error) && !late.error && (late.data as { reason?: string }).reason === "stale" && row.pr_number === null && observedMs(row, 5) === Date.parse(T(3)) && observedMs(row, 6) === Date.parse(T(6)),
      "n) per-PR observations: a late open snapshot of PR 5 is stale after PR 6 came and went",
      `late=${JSON.stringify(late.data)}, pr=${row.pr_number}, observed=${JSON.stringify(row.pr_observed)}`,
    );
  }
  // o) ticket_record_branch_head: record, repeat, second branch, delete, parallel writes, bad input, anon
  {
    const SHA1 = "a".repeat(40);
    const SHA2 = "b".repeat(40);
    const SHA3 = "c".repeat(40);
    const s = await scenario(["in_progress", "locked", "locked"]);
    const id = s.ids[0];
    // RL-25: every record carries the time of the observation; each call here is one minute later than the previous one.
    const base = Date.now() - 3600_000;
    let tick = 0;
    const rec = (branch: string, sha: string | null, at: Date = new Date(base + ++tick * 60_000)) =>
      db.rpc("ticket_record_branch_head", { p_ticket_run_id: id, p_branch: branch, p_sha: sha, p_observed_at: at.toISOString() });
    const heads = async () => {
      const obs = (await ticket(id)).branch_obs as Record<string, { sha: string | null }>;
      return Object.fromEntries(Object.entries(obs).filter(([, o]) => o.sha !== null).map(([k, o]) => [k, o.sha as string])) as Record<string, string>;
    };
    const changed = (r: { data: unknown; error: unknown }) => (r.error ? "error" : (r.data as { changed?: boolean }).changed);

    const first = await rec("slot-101-a", SHA1);
    const afterFirst = await heads();
    const repeat = await rec("slot-101-a", SHA1);
    report(
      changed(first) === true && changed(repeat) === false && JSON.stringify(afterFirst) === JSON.stringify({ "slot-101-a": SHA1 }),
      "o1) record a branch head: changed, then the same sha is not a change",
      `first=${JSON.stringify(first.data)}, repeat=${JSON.stringify(repeat.data)}, heads=${JSON.stringify(afterFirst)}`,
    );

    await rec("slot-101-b", SHA1);
    const newSha = await rec("slot-101-a", SHA2);
    const afterNew = await heads();
    report(
      changed(newSha) === true && afterNew["slot-101-a"] === SHA2 && afterNew["slot-101-b"] === SHA1 && Object.keys(afterNew).length === 2,
      "o2) a new sha changes only its branch",
      `new=${JSON.stringify(newSha.data)}, heads=${JSON.stringify(afterNew)}`,
    );

    const del = await rec("slot-101-a", null);
    const afterDel = await heads();
    const delAgain = await rec("slot-101-a", null);
    report(
      changed(del) === true && changed(delAgain) === false && JSON.stringify(afterDel) === JSON.stringify({ "slot-101-b": SHA1 }),
      "o3) null sha deletes the key, the other branch stays, a repeat delete is not a change",
      `del=${JSON.stringify(del.data)}, again=${JSON.stringify(delAgain.data)}, heads=${JSON.stringify(afterDel)}`,
    );

    const [pa, pb] = await Promise.all([rec("slot-101-p1", SHA2), rec("slot-101-p2", SHA3)]);
    const afterPar = await heads();
    report(
      changed(pa) === true && changed(pb) === true && afterPar["slot-101-p1"] === SHA2 && afterPar["slot-101-p2"] === SHA3 && afterPar["slot-101-b"] === SHA1,
      "o4) parallel writes of two branches of one ticket: both are in the map",
      `heads=${JSON.stringify(afterPar)}`,
    );

    const before = JSON.stringify(await heads());
    const bad = await Promise.all([rec("", SHA1), rec("x".repeat(256), SHA1), rec("slot-101-x", "zz".repeat(20)), rec("slot-101-x", "abc123")]);
    const after = JSON.stringify(await heads());
    report(
      bad.every((r) => r.error !== null && r.error.message.includes("bad input")) && before === after,
      "o5) bad input (empty/long branch, non-hex/short sha) is refused, the row is unchanged",
      `errors=${bad.map((r) => r.error?.message ?? "none").join(" | ")}, unchanged=${before === after}`,
    );

    const anonCall = await anon.rpc("ticket_record_branch_head", { p_ticket_run_id: id, p_branch: "slot-101-anon", p_sha: SHA1, p_observed_at: new Date().toISOString() });
    const afterAnon = await heads();
    report(
      anonCall.error?.code === "42501" && afterAnon["slot-101-anon"] === undefined,
      "o6) anon key is refused",
      `error=${anonCall.error?.code ?? "none"}, unchanged=${afterAnon["slot-101-anon"] === undefined}`,
    );
  }
  // (m, the backfill that removes pr_number from old reports, is not checked here: the dev database holds real reports with a
  // number written by the functions, so "no report has a number" would fail for the right reason, and a test row cannot be made
  // to look like pre-migration data without writing the number back by hand.)
} catch (error) {
  failed = true;
  console.log(`FAIL script error: ${error instanceof Error ? error.message : "unknown"}`);
} finally {
  for (const id of createdUsers) {
    const del = await db.auth.admin.deleteUser(id);
    if (del.error) console.log(`cleanup FAILED for a test user (${del.error.message}); remove auth user ${id} manually`);
  }
  console.log(`test users deleted (${createdUsers.length})`);
}
process.exit(failed ? 1 : 0);
