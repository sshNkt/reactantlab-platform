// RL-13b: removes what scripts/rl13b-seed-sprint1.ts created for the user TEST_LOGIN, and nothing else. Run by the owner only: node scripts/rl13b-cleanup.ts
// The user is NOT touched. The marker of the created data is the sprint run with the fake SEED_REPO and SEED_REPO_ID (another user cannot own it).
// ALL such runs of the user are handled: after Start Sprint 2 there are two (start_next_sprint copies repo and repo_id), the second one has live data of its own.
// Removed: (a) memory notes whose source points at rows of these runs (review:<id>, block:<review id>, merge:<ticket run id>, chat:<message id>, retro:<run id>),
// (b) these sprint runs and, by cascade, their ticket runs, reviews, chat, feed, retro answers. Notes that existed before the seed and notes the user
// deleted (e.g. chat_red) have other sources and stay. What is to be removed is printed first. Not undone: the runs the seed deleted from the user's old pass.
// KNOWN LIMIT: memory is recomputed after the seed (merge, grade, reconcile). That can update a note that existed before the seed (first_try, red_runs,
// work_on_next, a rubric ...): its source then points at these rows, and this cleanup deletes that note as a whole, with the old text.
// Stops if the login is not TEST_LOGIN (the only argument allowed is the same login), if the user is not exactly one, or if a run has the marker repo without the marker repo id.
// Keys come from the environment or .env.local and are never printed. Only the host and ids are printed.
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { SEED_REPO, SEED_REPO_ID, TEST_LOGIN } from "./rl13b-test-user.ts";

const asked = process.argv[2];
if (asked !== undefined && asked !== TEST_LOGIN) {
  console.error(`Refused: this script works only for the user ${TEST_LOGIN}.`);
  process.exit(1);
}

loadEnvLocal();
const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const db = createClient(url, requireEnv("SUPABASE_SECRET_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
console.log("database host:", new URL(url).host);

const must = <T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  if (r.data === null || r.data === undefined) throw new Error(`${what}: no data`);
  return r.data;
};

const users = must(await db.from("users").select("id, github_login").eq("github_login", TEST_LOGIN), "users select");
if (users.length !== 1 || users[0].github_login !== TEST_LOGIN) {
  console.error(`Refused: expected exactly one user ${TEST_LOGIN}, found ${users.length}.`);
  process.exit(1);
}
const userId = users[0].id as string;

const runs = must(await db.from("sprint_runs").select("id, repo, repo_id").eq("user_id", userId).eq("repo", SEED_REPO), "sprint_runs select");
if (runs.length === 0) {
  console.log("No seed run found: nothing to remove.");
  process.exit(0);
}
if (runs.some((r) => r.repo_id !== SEED_REPO_ID)) {
  console.error("Refused: a run with the seed repository has another repo id (marker mismatch).");
  process.exit(1);
}
const runIds = runs.map((r) => r.id as string);

const ticketRuns = must(await db.from("ticket_runs").select("id").eq("user_id", userId).in("sprint_run_id", runIds), "ticket_runs select").map((r) => r.id as string);
const ids = async (table: string, column: string, values: string[]): Promise<string[]> =>
  values.length === 0 ? [] : must(await db.from(table).select("id").eq("user_id", userId).in(column, values), `${table} select`).map((r) => r.id as string);
const reviewIds = await ids("reviews", "ticket_run_id", ticketRuns);
const chatIds = await ids("chat_messages", "ticket_run_id", ticketRuns);

const sources = [
  ...reviewIds.flatMap((i) => [`review:${i}`, `block:${i}`]),
  ...ticketRuns.map((i) => `merge:${i}`),
  ...chatIds.map((i) => `chat:${i}`),
  ...runIds.map((i) => `retro:${i}`),
];
const notes = must(await db.from("memories").select("id, topic, deleted_at").eq("user_id", userId).in("source", sources), "memories select");

console.log("Will remove sprint runs:", runIds.join(", "));
console.log("Ticket runs:", ticketRuns.length, "| reviews:", reviewIds.length, "| chat messages:", chatIds.length);
console.log("Memory notes (by source):", notes.map((n) => `${n.topic}${n.deleted_at ? " (deleted by user)" : ""}`).join(", ") || "none");

if (notes.length > 0) {
  must(await db.from("memories").delete().eq("user_id", userId).in("id", notes.map((n) => n.id as string)).select("id"), "memories delete");
}
must(await db.from("sprint_runs").delete().eq("user_id", userId).in("id", runIds).eq("repo", SEED_REPO).eq("repo_id", SEED_REPO_ID).select("id"), "sprint_runs delete");
console.log("Removed. The user and everything else of theirs is untouched.");
