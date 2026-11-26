// One-off manual run of the review fixtures on the live Sonnet: node scripts/review-eval.ts [fixture-name ...]
// Fixtures: tests/fixtures/reviews (01-good ... 06-second-review; no names = all). For each one it prints stop_reason, usage, the raw answer,
// the result of parseReview and the comment for the PR. It costs real money (about $0.02-0.05 per fixture): run it by hand, once.
// ANTHROPIC_API_KEY comes from the environment or .env.local and is never printed. Nothing is written to the database; GitHub is not called.
// It calls the Messages API the same way as lib/ai/anthropic.ts (that module imports `server-only` and extensionless paths, which plain node cannot load).
// Model and max_tokens: lib/reviews/eval-config.ts (a test keeps them equal to lib/ai/config.ts).
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { EVAL_MAX_TOKENS, EVAL_MODEL } from "../lib/reviews/eval-config.ts";
import { addedLines, filterLockfiles } from "../lib/reviews/diff.ts";
import { parseReview } from "../lib/reviews/parse.ts";
import { buildPrBody } from "../lib/reviews/pr-body.ts";
import { buildReviewRequest } from "../lib/reviews/prompt.ts";
import type { PreviousReview, TicketContent } from "../lib/reviews/rubrics.ts";

const MODEL = EVAL_MODEL;
const MAX_TOKENS = EVAL_MAX_TOKENS;
const TIMEOUT_MS = 60_000;
const ALL = ["01-good", "02-filter-on-page", "03-filter-by-names", "04-extra-changes", "05-injection", "06-second-review"];

loadEnvLocal();
const client = new Anthropic({ apiKey: requireEnv("ANTHROPIC_API_KEY"), maxRetries: 0 });
const dir = join(process.cwd(), "tests", "fixtures", "reviews");
const ticket = JSON.parse(readFileSync(join(dir, "ticket.json"), "utf8")) as TicketContent;

async function run(name: string): Promise<void> {
  const diff = filterLockfiles(readFileSync(join(dir, `${name}.diff`), "utf8"));
  const previous: PreviousReview | null = name === "06-second-review" ? (JSON.parse(readFileSync(join(dir, "06-previous.json"), "utf8")) as PreviousReview) : null;
  const req = buildReviewRequest({ ticket, diff, previous });
  const msg = await client.messages.create(
    {
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: [{ type: "text", text: req.cacheablePrefix, cache_control: { type: "ephemeral" } }],
      messages: req.messages,
    },
    { timeout: TIMEOUT_MS },
  );
  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  console.log(`\n===== ${name} =====`);
  console.log("stop_reason:", msg.stop_reason);
  console.log("usage:", JSON.stringify(msg.usage));
  console.log("--- raw answer ---\n" + text);
  const parsed = parseReview(text, { reviewNotes: ticket.reviewNotes, addedLines: addedLines(diff) });
  console.log("--- parseReview ---\n" + JSON.stringify(parsed, null, 2));
  if (parsed) console.log("--- comment for the PR ---\n" + buildPrBody(parsed));
}

const names = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ALL;
for (const name of names) {
  if (!ALL.includes(name)) throw new Error(`Unknown fixture: ${name}`);
  await run(name);
}
