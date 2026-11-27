// RL-13b: creates ONE fake user "rl13b-test" with a FINISHED Sprint 1, to check the retro screen (replies of the team, Questions to Kai,
// Work on next). Run by the owner only, after reading it: node scripts/rl13b-seed-sprint1.ts   (remove it afterwards: node scripts/rl13b-cleanup.ts)
// Keys come from the environment or .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY) and are never printed. Only the host and ids are printed.
// No GitHub call, no real repository (the repo name is fake). Sprint 2 is NOT started and no retro answer is stored, so the retro shows the form and,
// after Send/Skip, the Start Sprint 2 button.
// Refuses to run if the fake user already exists (run the cleanup first). It never touches any other user.
//
// What it creates (all for the fake user only):
//   - auth user + public.users row (login rl13b-test, access active)
//   - sprint run 1 (completed) and three ticket runs, all done, merged on three different UTC days
//   - Ana's reviews: the first ticket has a first review with remarks, then a clean one at the merged head; the other two have one review each with an edge-cases remark
//   - failed test runs (feed rows tests_result): 1 on the first ticket, 3 on the second -> Kai's reply "took 3 red runs"
//   - 5 questions to Kai in the chat (role user) + Kai's answers
//   - memory notes (To work on: edge cases of Ana, red runs and a stuck question of Kai; strength: first try of Noor) through upsert_memory,
//     so Work on next has a source (Ana's rubric wins) and the notes agree with what the rules of RL-11 would derive.
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { TEST_EMAIL, TEST_GITHUB_ID, TEST_LOGIN, TEST_REPO, TEST_REPO_ID } from "./rl13b-test-user.ts";

loadEnvLocal();
const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const db = createClient(url, requireEnv("SUPABASE_SECRET_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
console.log("database host:", new URL(url).host);

const SPRINT_ID = "00000000-0000-4000-8000-000000000011";
const ANA = "00000000-0000-4000-8000-000000000301";
const KAI = "00000000-0000-4000-8000-000000000302";
const NOOR = "00000000-0000-4000-8000-000000000303";
const RUBRICS = ["edge_cases", "structure", "readability", "robustness", "fits_codebase"] as const;
const DAY_MS = 86_400_000;

const must = <T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  if (r.data === null || r.data === undefined) throw new Error(`${what}: no data`);
  return r.data;
};
const sha = (n: number) => String(n).padStart(2, "0").repeat(20); // 40 lowercase hex characters
const iso = (ms: number) => new Date(ms).toISOString();
const scores = (needsAttention: boolean, remark: string | null) => ({
  v: 1,
  summary: "Looks fine overall.",
  remarks: remark ? [{ rubric: "edge_cases", text: remark }] : [],
  previous: false,
  rubrics: Object.fromEntries(RUBRICS.map((k) => [k, { level: k === "edge_cases" && needsAttention ? "needs_attention" : "good", note: "" }])),
});

// Refuse if the fake user is there already: by login or by the fake GitHub id.
const existing = must(await db.from("users").select("id").or(`github_login.eq.${TEST_LOGIN},github_id.eq.${TEST_GITHUB_ID}`), "users select");
if (existing.length > 0) {
  console.error(`The user ${TEST_LOGIN} already exists. Run node scripts/rl13b-cleanup.ts first.`);
  process.exit(1);
}

const tickets = must(await db.from("tickets").select("id, code, position, acceptance_criteria").eq("sprint_id", SPRINT_ID).order("position"), "tickets select");
if (tickets.length !== 3) throw new Error(`expected 3 tickets in Sprint 1, found ${tickets.length}`);

let userId: string | null = null;
try {
  const created = await db.auth.admin.createUser({ email: TEST_EMAIL, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser: ${created.error?.message}`);
  userId = created.data.user.id;
  must(await db.from("users").insert({ id: userId, github_id: TEST_GITHUB_ID, github_login: TEST_LOGIN, access_status: "active" }).select("id").single(), "users insert");

  const start = Date.now() - 3 * DAY_MS;
  const mergedAt = [start + 1 * 3_600_000, start + 1 * DAY_MS + 3_600_000, start + 2 * DAY_MS + 3_600_000]; // 24 hours apart: always three different UTC days
  const completedAt = mergedAt[2];
  const run = must(
    await db.from("sprint_runs").insert({ user_id: userId, sprint_id: SPRINT_ID, repo: TEST_REPO, repo_id: TEST_REPO_ID, invite_status: "accepted", current_day: 3, created_at: iso(start), completed_at: iso(completedAt) }).select("id").single(),
    "sprint_runs insert",
  );
  const attempts = [2, 4, 1];
  const runs = must(
    await db
      .from("ticket_runs")
      .insert(tickets.map((t, i) => ({ user_id: userId, sprint_run_id: run.id, ticket_id: t.id, status: "done", pr_number: i + 1, head_sha: sha(i + 1), attempts: attempts[i], started_at: iso(start), merged_at: iso(mergedAt[i]) })))
      .select("id, ticket_id"),
    "ticket_runs insert",
  );
  const runOf = (i: number) => runs.find((r) => r.ticket_id === tickets[i].id)!.id as string;

  // Ana's reviews. Ticket 1: first review (older head, remarks), then a clean one at the merged head. Tickets 2 and 3: one review each, edge cases need attention.
  const remark = "Check what happens with an empty list.";
  const row = (i: number, head: string, at: number, s: unknown) => ({ user_id: userId, ticket_run_id: runOf(i), comment: "Review comment.", rubric_scores: s, verdict: "approve", head_sha: head, status: "done", ai_outcome: "ok", created_at: iso(at) });
  const reviews = must(
    await db
      .from("reviews")
      .insert([
        row(0, sha(11), mergedAt[0] - 1_800_000, scores(true, remark)),
        row(0, sha(1), mergedAt[0] - 600_000, scores(false, null)),
        row(1, sha(2), mergedAt[1] - 600_000, scores(true, remark)),
        row(2, sha(3), mergedAt[2] - 600_000, scores(true, remark)),
      ])
      .select("id, ticket_run_id, head_sha"),
    "reviews insert",
  );
  const lastReview = reviews.find((r) => r.ticket_run_id === runOf(2) && r.head_sha === sha(3))!.id as string;

  // Failed test runs: one on ticket 1, three on ticket 2 (the counted runs of the feed, as the grade writes them).
  const failed = [0, 1, 1, 1].map((i, n) => ({
    user_id: userId, sprint_run_id: run.id, ticket_run_id: runOf(i), kind: "tests_result",
    params: { ticket: tickets[i].code, passed: 1, total: 3, status: "failed" }, created_at: iso(start + (n + 1) * 600_000),
  }));
  must(await db.from("activity").insert(failed).select("id"), "activity insert");

  // Questions to Kai (role user) and his answers; two on a closed ticket, three on another.
  const chat: Array<{ i: number; text: string }> = [
    { i: 0, text: "Where do I start with the services list?" },
    { i: 0, text: "Why does the test expect a sorted list?" },
    { i: 1, text: "What does 'got 201' mean in the failing test?" },
    { i: 1, text: "How do I check for a taken slot?" },
    { i: 1, text: "Should the check run in the database?" },
  ];
  const messages = must(
    await db
      .from("chat_messages")
      .insert(chat.flatMap((m, n) => [
        { user_id: userId, ticket_run_id: runOf(m.i), role: "user", content: m.text, created_at: iso(start + n * 60_000) },
        { user_id: userId, ticket_run_id: runOf(m.i), role: "kai", content: "Look at the test again. What is different?", created_at: iso(start + n * 60_000 + 1) },
      ]))
      .select("id, role, content"),
    "chat_messages insert",
  );
  const stuckMessage = messages.find((m) => m.role === "user" && m.content.startsWith("How do I check"))!.id as string;

  // Memory notes through the same function the app uses (texts: ТЗ дашборд, "Память команды"). The feed events are written by the function.
  const note = async (persona: string, topic: string, kind: string, text: string, source: string, ticketRunId: string) =>
    must(await db.rpc("upsert_memory", { p_user_id: userId, p_persona_id: persona, p_topic: topic, p_kind: kind, p_note: text, p_source: source, p_ticket_run_id: ticketRunId, p_sprint_run_id: run.id }), `upsert_memory ${topic}`);
  await note(ANA, "rubric:edge_cases", "work_on", "Check edge cases: empty and boundary inputs slip through", `review:${lastReview}`, runOf(2));
  await note(KAI, "red_runs", "work_on", `3 red runs on ${tickets[1].code}: run the tests locally before you push`, `merge:${runOf(1)}`, runOf(1));
  const criterion = (tickets[1].acceptance_criteria as Array<{ text?: string }> | null)?.[0]?.text;
  if (criterion) await note(KAI, "chat_red", "work_on", `You got stuck on "${criterion}" in ${tickets[1].code}: read the expected and got lines first`, `chat:${stuckMessage}`, runOf(1));
  await note(NOOR, "first_try", "strength", `You shipped ${tickets[2].code} on the first try`, `merge:${runOf(2)}`, runOf(2));

  console.log(`Created ${TEST_LOGIN}: user ${userId}, sprint run ${run.id}. Sprint 2 not started, no retro answer stored.`);
  console.log("Remove everything with: node scripts/rl13b-cleanup.ts");
} catch (error) {
  console.error("Seed failed:", error instanceof Error ? error.message : "unknown error");
  if (userId) {
    // Cascade removes everything created so far for this user only.
    const del = await db.auth.admin.deleteUser(userId);
    console.error(del.error ? "Cleanup of the half-made user failed; run node scripts/rl13b-cleanup.ts" : "The half-made user was removed.");
  }
  process.exitCode = 1;
}
