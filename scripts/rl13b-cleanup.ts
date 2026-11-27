// RL-13b: removes what scripts/rl13b-seed-sprint1.ts created for the user TEST_LOGIN, and nothing else. Run by the owner only: node scripts/rl13b-cleanup.ts
// The user is NOT touched. The marker of the created data is the seed sprint run: its repository is the fake SEED_REPO with SEED_REPO_ID (another user
// cannot own it). Removed: (a) memory notes whose source points at the seed rows (review:<id>, merge:<ticket run id>, chat:<message id>, retro:<seed run id>),
// (b) the seed sprint run and, by cascade, its ticket runs, reviews, chat, feed, retro answer. Notes that existed before the seed and notes the user
// deleted (e.g. chat_red) have other sources and stay. What is to be removed is printed first. Not undone: the runs the seed deleted from the user's old pass.
// Stops if the login is not TEST_LOGIN (the only argument allowed is the same login), if the user is not exactly one, or if the marker does not match.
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
if (runs.length !== 1 || runs[0].repo_id !== SEED_REPO_ID) {
  console.error("Refused: the marker does not match (one run with the seed repository and repo id expected).");
  process.exit(1);
}
const runId = runs[0].id as string;

const ticketRuns = must(await db.from("ticket_runs").select("id").eq("user_id", userId).eq("sprint_run_id", runId), "ticket_runs select").map((r) => r.id as string);
const ids = async (table: string, column: string, values: string[]): Promise<string[]> =>
  values.length === 0 ? [] : must(await db.from(table).select("id").eq("user_id", userId).in(column, values), `${table} select`).map((r) => r.id as string);
const reviewIds = await ids("reviews", "ticket_run_id", ticketRuns);
const chatIds = await ids("chat_messages", "ticket_run_id", ticketRuns);

const sources = [...reviewIds.map((i) => `review:${i}`), ...ticketRuns.map((i) => `merge:${i}`), ...chatIds.map((i) => `chat:${i}`), `retro:${runId}`];
const notes = must(await db.from("memories").select("id, topic, deleted_at").eq("user_id", userId).in("source", sources), "memories select");

console.log("Will remove sprint run:", runId);
console.log("Ticket runs:", ticketRuns.length, "| reviews:", reviewIds.length, "| chat messages:", chatIds.length);
console.log("Memory notes (by source):", notes.map((n) => `${n.topic}${n.deleted_at ? " (deleted by user)" : ""}`).join(", ") || "none");

if (notes.length > 0) {
  must(await db.from("memories").delete().eq("user_id", userId).in("id", notes.map((n) => n.id as string)).select("id"), "memories delete");
}
must(await db.from("sprint_runs").delete().eq("user_id", userId).eq("id", runId).eq("repo", SEED_REPO).eq("repo_id", SEED_REPO_ID).select("id"), "sprint_runs delete");
console.log("Removed. The user and everything else of theirs is untouched.");
