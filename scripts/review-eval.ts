// Manual evaluation of Ana's review on the live model (RL-19). Run it by hand, it costs real money:
//   ! node --no-warnings scripts/review-eval.ts --set all
// Options: --set sl04|rl09|all (default all), --runs N (default 3), --budget USD (default 2, at most 5, one limit for the whole run), --case <id> (one case;
// a case that needs the live answer of another one, as 08b-m1-fixed, brings it along).
// Before every call the worst case is estimated (input by length, the whole max_tokens as output); if spent + worst case > budget, the run stops and says so.
// Results: .review-eval/<time>.json (every call: raw answer, stop_reason, usage, price, parse, leaksReference, checks) and .md (criteria 1-10 and the sheet for the owner).
// ANTHROPIC_API_KEY comes from the environment or .env.local; it is never printed or written. Errors are reported by class and HTTP status only.
// Nothing is written to the database; GitHub is not called. Model and max_tokens: lib/reviews/eval-config.ts.
// The pipeline verdict (criterion 1) is taken from the fixtures; tests/review-eval-fixtures.test.ts checks it against decideBlock + planReview.
import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { EVAL_MAX_TOKENS, EVAL_MODEL } from "../lib/reviews/eval-config.ts";
import { loadRl09, loadSl04, selectCases, type SetName } from "../lib/reviews/eval/load.ts";
import { buildMarkdown } from "../lib/reviews/eval/report.ts";
import { saveRunJson, writeFileAtomic } from "../lib/reviews/eval/persist.ts";
import { runEval, type ModelCall } from "../lib/reviews/eval/run.ts";
import type { EvalRun } from "../lib/reviews/eval/types.ts";

const TIMEOUT_MS = 60_000;
/** The ceiling of --budget: a typo must not become a large bill. */
const MAX_BUDGET_USD = 5;

const { values } = parseArgs({
  options: { set: { type: "string", default: "all" }, runs: { type: "string", default: "3" }, budget: { type: "string", default: "2" }, case: { type: "string" } },
});
if (!["sl04", "rl09", "all"].includes(values.set)) throw new Error(`--set must be sl04, rl09 or all`);
const runs = Number(values.runs);
const budget = Number(values.budget);
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs must be an integer from 1 to 10");
if (!Number.isFinite(budget) || budget <= 0) throw new Error("--budget must be a positive number");
if (budget > MAX_BUDGET_USD) throw new Error(`--budget is limited to $${MAX_BUDGET_USD} per run (got ${budget}); use several smaller runs instead`);

loadEnvLocal();
const client = new Anthropic({ apiKey: requireEnv("ANTHROPIC_API_KEY"), maxRetries: 0 });

const call: ModelCall = async (req) => {
  const msg = await client.messages.create(
    {
      model: EVAL_MODEL,
      max_tokens: EVAL_MAX_TOKENS,
      // As lib/ai/anthropic.ts: the cacheable prefix with cache_control, then `req.system` as a second block when it is not empty.
      system: [
        ...(req.cacheablePrefix === "" ? [] : [{ type: "text" as const, text: req.cacheablePrefix, cache_control: { type: "ephemeral" as const } }]),
        ...(req.system === "" ? [] : [{ type: "text" as const, text: req.system }]),
      ],
      messages: req.messages,
    },
    { timeout: TIMEOUT_MS },
  );
  const u = msg.usage;
  return {
    text: msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
    stopReason: msg.stop_reason,
    usage: { input: u.input_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens },
  };
};

const root = process.cwd();
const cases = selectCases([...loadSl04(root), ...loadRl09(root)], { set: values.set as SetName, caseId: values.case ?? null });
console.log(`cases: ${cases.map((c) => `${c.set}/${c.id}`).join(", ")}; runs ${runs}; budget $${budget}`);

const stamp = new Date().toISOString();
const outDir = join(root, ".review-eval");
mkdirSync(outDir, { recursive: true });
const base = join(outDir, stamp.replace(/[:.]/g, "-"));
// The JSON is rewritten (atomically) after every call and at the end, also on an exception. On Ctrl-C (SIGINT) the `finally` of runEval does not run:
// only the call in flight at that moment is lost, everything before it is already saved. A failed summary does not stop the records from being written.
const saveJson = (r: EvalRun): void => void saveRunJson(`${base}.json`, stamp, r, cases);
const run = await runEval({ cases, runs, budgetUsd: budget, model: EVAL_MODEL, maxTokens: EVAL_MAX_TOKENS, call, log: (l) => console.log(l), onProgress: saveJson });
const summary = saveRunJson(`${base}.json`, stamp, run, cases);
if (summary === null) throw new Error(`the summary could not be built; the call records are in ${base}.json`);
writeFileAtomic(`${base}.md`, buildMarkdown(stamp, run, summary));
console.log(`spent $${run.spentUsd.toFixed(4)}${run.stopped ? ` (STOPPED: ${run.stopped.reason})` : ""}${summary.failed > 0 ? `; failed calls: ${summary.failed}` : ""}\nwritten: ${base}.json, ${base}.md`);
