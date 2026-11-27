// RL-13b: gives the existing user (TEST_LOGIN, found by users.github_login) a FINISHED Sprint 1 to check the retro screen (replies of the team,
// Questions to Kai, Work on next). Run by the owner only, after reading it: node scripts/rl13b-seed-sprint1.ts   (undo: node scripts/rl13b-cleanup.ts)
// Keys come from the environment or .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY) and are never printed. Only the host and ids are printed.
// No GitHub call. The seed run has a fake repository (SEED_REPO), which is also the marker the cleanup looks for.
//
// What it does, in order:
//   1. Finds exactly one user with the login; otherwise stops.
//   2. Stops if the seed run already exists (run the cleanup first).
//   3. Prints and then DELETES the user's current sprint runs (and, by cascade, their ticket runs, reviews, chat messages, standups, feed rows,
//      retro answers). It deletes sprint_runs of this user only. This step is NOT undone by the cleanup.
//   4. Creates a completed Sprint 1: three done tickets on three UTC days, Ana's reviews (first ticket: first review with remarks), failed test runs
//      (1 on the first ticket, 3 on the second), 5 questions to Kai, and memory notes through upsert_memory. Sprint 2 is not started, no retro answer stored.
// KNOWN LIMIT: after the seed the app recomputes memory from history (merge, grade, reconcile). That can UPDATE a note that existed before the seed
// (first_try, red_runs, work_on_next, a rubric ...): its source then points at seed rows, and the cleanup removes that note as a whole, with the old text.
// The list of existing notes is printed before the inserts, so the owner can see what is at risk.
// Memory: a topic that already exists for the user (active OR deleted by the user, e.g. chat_red) is NOT touched: the seed skips it and says so.
// A persona that already has 8 active notes gets nothing new (the database would evict an old note, which the cleanup could not undo).
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { SEED_REPO, SEED_REPO_ID, TEST_LOGIN } from "./rl13b-test-user.ts";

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
const MAX_ACTIVE_NOTES = 8;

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
const count = async (table: string, column: string, ids: string[]): Promise<number> => {
  if (ids.length === 0) return 0;
  const r = await db.from(table).select("id", { count: "exact", head: true }).in(column, ids);
  if (r.error) throw new Error(`${table} count: ${r.error.message}`);
  return r.count ?? 0;
};

// 1. The user: exactly one row with this login.
const users = must(await db.from("users").select("id").eq("github_login", TEST_LOGIN), "users select");
if (users.length !== 1) {
  console.error(`Stopped: expected exactly one user with the login ${TEST_LOGIN}, found ${users.length}.`);
  process.exit(1);
}
const userId = users[0].id as string;
console.log("user id:", userId);

// 2. Already seeded?
const seeded = must(await db.from("sprint_runs").select("id").eq("user_id", userId).eq("repo", SEED_REPO), "sprint_runs select");
if (seeded.length > 0) {
  console.error("Stopped: the seed run already exists. Run node scripts/rl13b-cleanup.ts first.");
  process.exit(1);
}

const tickets = must(await db.from("tickets").select("id, code, position, acceptance_criteria").eq("sprint_id", SPRINT_ID).order("position"), "tickets select");
if (tickets.length !== 3) {
  console.error(`Stopped: expected 3 tickets in Sprint 1, found ${tickets.length}.`);
  process.exit(1);
}

// 3. Print, then delete the current runs of this user.
const oldRuns = must(await db.from("sprint_runs").select("id, repo, completed_at").eq("user_id", userId), "sprint_runs select");
const oldIds = oldRuns.map((r) => r.id as string);
if (oldIds.length > 0) {
  const oldTickets = must(await db.from("ticket_runs").select("id, status, tickets!inner(code)").eq("user_id", userId).in("sprint_run_id", oldIds), "ticket_runs select");
  const trIds = oldTickets.map((r) => r.id as string);
  console.log("Will delete sprint runs:", oldIds.join(", "));
  console.log("Ticket runs:", oldTickets.map((r) => `${(Array.isArray(r.tickets) ? r.tickets[0] : r.tickets)?.code}:${r.status}`).join(", ") || "none");
  console.log(
    "Rows removed by cascade:",
    JSON.stringify({
      ticket_runs: trIds.length,
      reviews: await count("reviews", "ticket_run_id", trIds),
      chat_messages: await count("chat_messages", "ticket_run_id", trIds),
      standups: await count("standups", "ticket_run_id", trIds),
      activity: await count("activity", "sprint_run_id", oldIds),
      retro_feedback: await count("retro_feedback", "sprint_run_id", oldIds),
    }),
  );
  console.log("Memory notes stay (ticket_run_id becomes null); their feed lines go with the runs.");
  must(await db.from("sprint_runs").delete().eq("user_id", userId).in("id", oldIds).select("id"), "sprint_runs delete");
  console.log("Deleted.");
} else {
  console.log("The user has no sprint runs: nothing to delete.");
}

// 4. The finished Sprint 1.
// Noon UTC three days ago: with merges 1 h, 25 h and 49 h later the sprint always spans three UTC days ("3 days" in the header and in Noor's reply).
const start = Math.floor((Date.now() - 3 * DAY_MS) / DAY_MS) * DAY_MS + 12 * 3_600_000;
const mergedAt = [start + 3_600_000, start + DAY_MS + 3_600_000, start + 2 * DAY_MS + 3_600_000]; // 24 hours apart: always three different UTC days
const run = must(
  await db.from("sprint_runs").insert({ user_id: userId, sprint_id: SPRINT_ID, repo: SEED_REPO, repo_id: SEED_REPO_ID, invite_status: "accepted", current_day: 3, created_at: iso(start), completed_at: iso(mergedAt[2]) }).select("id").single(),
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
const reviewRow = (i: number, head: string, at: number, s: unknown) => ({ user_id: userId, ticket_run_id: runOf(i), comment: "Review comment.", rubric_scores: s, verdict: "approve", head_sha: head, status: "done", ai_outcome: "ok", created_at: iso(at) });
const reviews = must(
  await db
    .from("reviews")
    .insert([
      reviewRow(0, sha(11), mergedAt[0] - 1_800_000, scores(true, remark)),
      reviewRow(0, sha(1), mergedAt[0] - 600_000, scores(false, null)),
      reviewRow(1, sha(2), mergedAt[1] - 600_000, scores(true, remark)),
      reviewRow(2, sha(3), mergedAt[2] - 600_000, scores(true, remark)),
    ])
    .select("id, ticket_run_id, head_sha"),
  "reviews insert",
);
const lastReview = reviews.find((r) => r.ticket_run_id === runOf(2) && r.head_sha === sha(3))!.id as string;

// Failed test runs: one on ticket 1, three on ticket 2 (the counted runs of the feed, as the grade writes them).
must(
  await db
    .from("activity")
    .insert([0, 1, 1, 1].map((i, n) => ({ user_id: userId, sprint_run_id: run.id, ticket_run_id: runOf(i), kind: "tests_result", params: { ticket: tickets[i].code, passed: 1, total: 3, status: "failed" }, created_at: iso(start + (n + 1) * 600_000) })))
    .select("id"),
  "activity insert",
);

// Questions to Kai (role user) and his answers: two on a closed ticket, three on another.
const chat = [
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

// Memory notes (texts: ТЗ дашборд, "Память команды"), through the function the app uses. Existing topics are skipped, see the header.
const have = must(await db.from("memories").select("persona_id, topic, source, deleted_at").eq("user_id", userId), "memories select");
const PERSONA_NAME: Record<string, string> = { [ANA]: "Ana", [KAI]: "Kai", [NOOR]: "Noor" };
console.log(`Existing memory notes of the user (${have.length}), before any insert:`);
for (const m of have) console.log(`  ${PERSONA_NAME[m.persona_id as string] ?? m.persona_id} | ${m.topic} | ${m.source} | deleted: ${m.deleted_at ? "yes" : "no"}`);
const activeOf = (persona: string) => have.filter((m) => m.persona_id === persona && m.deleted_at === null).length;
const added: Record<string, number> = {};
const note = async (persona: string, topic: string, kind: string, text: string, source: string, ticketRunId: string) => {
  if (have.some((m) => m.persona_id === persona && m.topic === topic)) return console.log(`Memory topic ${topic}: exists (active or deleted by the user), left untouched.`);
  if (activeOf(persona) + (added[persona] ?? 0) >= MAX_ACTIVE_NOTES) return console.log(`Memory topic ${topic}: the persona has ${MAX_ACTIVE_NOTES} notes already, skipped.`);
  const outcome = must(await db.rpc("upsert_memory", { p_user_id: userId, p_persona_id: persona, p_topic: topic, p_kind: kind, p_note: text, p_source: source, p_ticket_run_id: ticketRunId, p_sprint_run_id: run.id }), `upsert_memory ${topic}`);
  added[persona] = (added[persona] ?? 0) + (outcome === "inserted" ? 1 : 0);
  console.log(`Memory topic ${topic}: ${outcome}.`);
};
await note(ANA, "rubric:edge_cases", "work_on", "Check edge cases: empty and boundary inputs slip through", `review:${lastReview}`, runOf(2));
await note(KAI, "red_runs", "work_on", `3 red runs on ${tickets[1].code}: run the tests locally before you push`, `merge:${runOf(1)}`, runOf(1));
const criterion = (tickets[1].acceptance_criteria as Array<{ text?: string }> | null)?.[0]?.text;
if (criterion) await note(KAI, "chat_red", "work_on", `You got stuck on "${criterion}" in ${tickets[1].code}: read the expected and got lines first`, `chat:${stuckMessage}`, runOf(1));
await note(NOOR, "first_try", "strength", `You shipped ${tickets[2].code} on the first try`, `merge:${runOf(2)}`, runOf(2));

console.log(`Done: sprint run ${run.id} (marker repo ${SEED_REPO}). Sprint 2 not started, no retro answer stored.`);
console.log("Undo (the seed run and its notes; the runs deleted in step 3 do not come back): node scripts/rl13b-cleanup.ts");
