// Check of claim_github_event on the dev database from .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY).
// Run: node scripts/check-claim-github-event.ts
// Parallel RPCs over HTTP do not guarantee overlapping transactions; with sequential execution the expected
// result is the same. This verifies the semantics on real SQL; it is not a stress test.
// Only the host is printed, never keys. The test row is deleted in finally (needs the delete grant for service_role).
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const db = createClient(url, requireEnv("SUPABASE_SECRET_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
console.log("database host:", new URL(url).host);

const deliveryId = `p6-claim-check-${randomUUID()}`;
const LEASE_SECONDS = 300;
let failed = false;
const report = (ok: boolean, name: string, detail: string) => {
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

type Claim = { status?: string; token?: string } | null;
const claim = () =>
  db.rpc("claim_github_event", {
    p_delivery_id: deliveryId,
    p_event: "p6_check",
    p_action: null,
    p_repo: null,
    p_payload: {},
    p_lease_seconds: LEASE_SECONDS,
  });
const readRow = async () => {
  const { data, error } = await db
    .from("github_events")
    .select("claimed_at, claim_token, processed_at")
    .eq("delivery_id", deliveryId)
    .maybeSingle();
  if (error) throw new Error(`select: ${error.message}`);
  return data;
};
// The same update as releaseClaim in lib/github/event-store.ts.
const release = (token: string) =>
  db
    .from("github_events")
    .update({ claimed_at: null, claim_token: null })
    .eq("delivery_id", deliveryId)
    .eq("claim_token", token)
    .is("processed_at", null)
    .select("id");

try {
  // a) two parallel claims of one id
  const results = await Promise.all([claim(), claim()]);
  const errors = results.map((r) => r.error?.message).filter(Boolean);
  const claims = results.map((r) => r.data as Claim);
  const claimed = claims.filter((c) => c?.status === "claimed" && typeof c.token === "string");
  const inProgress = claims.filter((c) => c?.status === "in_progress");
  report(
    errors.length === 0 && claimed.length === 1 && inProgress.length === 1,
    "a) parallel claim",
    errors.length ? `rpc error: ${errors.join("; ")}` : `statuses=${claims.map((c) => c?.status).join(",")}`,
  );
  const ownToken = claimed[0]?.token;

  // b) release with a foreign token changes nothing
  const before = await readRow();
  const foreign = await release(randomUUID());
  const afterForeign = await readRow();
  report(
    !foreign.error && foreign.data?.length === 0 && JSON.stringify(before) === JSON.stringify(afterForeign) && before?.claim_token === ownToken,
    "b) release with a foreign token",
    foreign.error ? `error: ${foreign.error.message}` : `updated=${foreign.data?.length}, row unchanged=${JSON.stringify(before) === JSON.stringify(afterForeign)}`,
  );

  // c) release with the own token
  const own = ownToken ? await release(ownToken) : null;
  const afterOwn = await readRow();
  report(
    !!own && !own.error && own.data?.length === 1 && afterOwn?.claimed_at === null && afterOwn?.claim_token === null,
    "c) release with the own token",
    `updated=${own?.data?.length ?? "-"}, claimed_at=${afterOwn?.claimed_at === null ? "null" : "set"}, claim_token=${afterOwn?.claim_token === null ? "null" : "set"}`,
  );
} finally {
  const del = await db.from("github_events").delete().eq("delivery_id", deliveryId).select("id");
  if (del.error) console.log(`cleanup FAILED (delete not possible: ${del.error.message}); remove delivery_id ${deliveryId} manually`);
  else console.log(`test row deleted (${del.data?.length ?? 0})`);
}
process.exit(failed ? 1 : 0);
