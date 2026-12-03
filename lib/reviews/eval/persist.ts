// Saving of the run JSON (RL-19). Local files only; no network, no keys. Imports carry the .ts extension for scripts/review-eval.ts.
import { renameSync, writeFileSync } from "node:fs"
import { buildJson } from "./report.ts"
import { summarize, type Summary } from "./summary.ts"
import type { EvalCase, EvalRun } from "./types.ts"

/** Writes next to the target and renames it over: a reader (or a crash in the middle of a write) never sees a half-written file. */
export function writeFileAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

/**
 * Writes `<path>` with every call record. When the summary cannot be built, the records are still written (`summary: null`, the error class
 * in `summaryError`) and the summary error is not thrown: the paid answers matter more, and this is also called from a `finally`.
 * Returns the summary or null.
 */
export function saveRunJson(path: string, stamp: string, run: EvalRun, cases: EvalCase[], summarizeRun: typeof summarize = summarize): Summary | null {
  let summary: Summary | null = null
  let summaryError: string | null = null
  try {
    summary = summarizeRun(run, cases)
  } catch (e) {
    summaryError = e instanceof Error ? e.name : "error"
  }
  const body = summary ? buildJson(stamp, run, summary) : { generatedAt: stamp, run, summary: null, summaryError }
  writeFileAtomic(path, JSON.stringify(body, null, 2))
  return summary
}
