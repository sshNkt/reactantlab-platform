// RL-13b: removes the fake user "rl13b-test" made by scripts/rl13b-seed-sprint1.ts, with everything of theirs (cascade from the auth user:
// users, sprint runs, ticket runs, reviews, chat, feed, memory notes). Run by the owner only: node scripts/rl13b-cleanup.ts
// Safety: the login is fixed in code (the only argument allowed is the same login); the row found must match the fake login, the fake GitHub id
// and the fake email, otherwise nothing is deleted. It never touches any other user.
// Keys come from the environment or .env.local and are never printed.
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { TEST_EMAIL, TEST_GITHUB_ID, TEST_LOGIN } from "./rl13b-test-user.ts";

const asked = process.argv[2];
if (asked !== undefined && asked !== TEST_LOGIN) {
  console.error(`Refused: this script removes only the user ${TEST_LOGIN}.`);
  process.exit(1);
}

loadEnvLocal();
const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const db = createClient(url, requireEnv("SUPABASE_SECRET_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
console.log("database host:", new URL(url).host);

const found = await db.from("users").select("id, github_login, github_id, email").eq("github_login", TEST_LOGIN);
if (found.error) throw new Error(`users select: ${found.error.message}`);
if (found.data.length === 0) {
  console.log(`No user ${TEST_LOGIN}: nothing to remove.`);
  process.exit(0);
}
if (found.data.length !== 1) {
  console.error(`Refused: ${found.data.length} rows with the login ${TEST_LOGIN}; remove by hand.`);
  process.exit(1);
}
const user = found.data[0];
const auth = await db.auth.admin.getUserById(user.id as string);
if (user.github_login !== TEST_LOGIN || user.github_id !== TEST_GITHUB_ID || auth.error || auth.data.user?.email !== TEST_EMAIL) {
  console.error("Refused: the user does not match the fake test user (login, GitHub id, email). Nothing was deleted.");
  process.exit(1);
}
const del = await db.auth.admin.deleteUser(user.id as string);
if (del.error) throw new Error(`deleteUser: ${del.error.message}`);
console.log(`Removed ${TEST_LOGIN} and everything of theirs.`);
