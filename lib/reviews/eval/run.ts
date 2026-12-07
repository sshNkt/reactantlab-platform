// The evaluation loop: the requests are built as in production, the model is a function that the caller passes in (no network here).
import type { ModelId } from "../../ai/pricing-core.ts"
import { filterForReview } from "../diff.ts"
import { buildReviewRequest, type ReviewRequest } from "../prompt.ts"
import type { ParsedReview, PreviousReview } from "../rubrics.ts"
import { checkAnswer } from "./checks.ts"
import { costOf, worstCaseUsd } from "./cost.ts"
import { callsAna, fixturePipeline } from "./load.ts"
import type { CallRecord, EvalCase, EvalRun, ModelAnswer, Pipeline, StopInfo } from "./types.ts"

export type ModelCall = (req: ReviewRequest) => Promise<ModelAnswer>

export type RunOptions = {
  cases: EvalCase[]
  runs: number
  budgetUsd: number
  model: ModelId
  maxTokens: number
  call: ModelCall
  /** Pipeline of a case (production: decideBlock + planReview). Default: the fixture's `expected.pipeline`. */
  pipelineOf?: (c: EvalCase) => Pipeline
  /** Progress line without any secret; default: nothing. */
  log?: (line: string) => void
  /** Called with the run so far after every call and once more at the end (also when something throws), so paid results are never lost. */
  onProgress?: (run: EvalRun) => void
}

/** Consecutive failed calls after which the run stops (a wrong key or an outage would otherwise try every case). */
export const MAX_CONSECUTIVE_ERRORS = 3

/** The HTTP status of a failed call, or null when the error has none (network, timeout, abort). */
export function errorStatus(e: unknown): number | null {
  if (typeof e !== "object" || e === null || !("status" in e)) return null
  const status = (e as { status: unknown }).status
  return typeof status === "number" ? status : null
}

/** A label of a failed call that is safe to print: the class name and the HTTP status, never the message or the headers. */
export function errorLabel(e: unknown): string {
  const name = e instanceof Error ? e.constructor.name : typeof e
  const status = errorStatus(e)
  return `${name}${status === null ? "" : ` status=${status}`}`
}

/** A 4xx answer was refused before any work (no charge); no status or 5xx may have been charged, so the worst case is counted. */
export const mayHaveBeenCharged = (status: number | null): boolean => status === null || status >= 500

const previousOf = (p: ParsedReview): PreviousReview => ({ summary: p.summary, remarks: p.remarks })

type Slot = { stop: StopInfo | null; spent: number; errors: number; records: CallRecord[] }

function baseRecord(c: EvalCase, run: number): CallRecord {
  return {
    set: c.set,
    caseId: c.id,
    run,
    skipped: null,
    error: null,
    raw: null,
    stopReason: null,
    usage: null,
    costUsd: 0,
    costEstimated: false,
    hadPrevious: false,
    parsed: null,
    checks: checkAnswer(c, null, "", false).checks,
  }
}

/** The previous review of a case in this run: fixed, or the live parsed answer of `previousFrom`. `undefined` = the live one is missing. */
function resolvePrevious(c: EvalCase, live: Map<string, ParsedReview | null>): PreviousReview | null | undefined {
  if (c.previousFrom === null) return c.previous
  const from = live.get(c.previousFrom)
  return from ? previousOf(from) : undefined
}

async function oneCall(o: RunOptions, slot: Slot, c: EvalCase, run: number, previous: PreviousReview | null): Promise<ParsedReview | null> {
  const reviewDiff = filterForReview(c.diff)
  // The team memory block is empty, as for a student without memories.
  const req = buildReviewRequest({ ticket: c.ticket, diff: reviewDiff, previous, memory: "" })
  const worst = worstCaseUsd(o.model, req, o.maxTokens)
  const rec = { ...baseRecord(c, run), hadPrevious: previous !== null }
  // The stop is an estimate (BYTES_PER_TOKEN_ESTIMATE in cost.ts), so the real spend may pass the budget by at most one call.
  if (slot.spent + worst > o.budgetUsd) {
    slot.stop = { reason: "budget", set: c.set, caseId: c.id, run, spentUsd: slot.spent, worstCaseUsd: worst }
    return null
  }
  let answer: ModelAnswer
  try {
    answer = await o.call(req)
  } catch (e) {
    slot.errors++
    // 4xx: $0. No status or 5xx: the call may have been charged, so the worst case is added and the cost is marked as an estimate.
    const estimated = mayHaveBeenCharged(errorStatus(e))
    const cost = estimated ? worst : 0
    slot.spent += cost
    slot.records.push({ ...rec, error: errorLabel(e), costUsd: cost, costEstimated: estimated })
    o.log?.(`${c.set} ${c.id} run ${run}: call failed (${errorLabel(e)})${estimated ? `, counted at the worst case $${cost.toFixed(4)}` : ""}`)
    if (slot.errors >= MAX_CONSECUTIVE_ERRORS) slot.stop = { reason: "errors", set: c.set, caseId: c.id, run, spentUsd: slot.spent, worstCaseUsd: worst }
    return null
  }
  // The answer is paid for: it is recorded before any parsing, so a throw in the checks does not lose the raw text and the usage.
  // A non-numeric usage gives a NaN cost, which would turn off the budget stop (NaN comparisons are false): count the worst case instead.
  const computed = costOf(o.model, answer.usage)
  const costKnown = Number.isFinite(computed)
  const cost = costKnown ? computed : worst
  slot.spent += cost
  slot.errors = 0
  const paid: CallRecord = { ...rec, raw: answer.text, stopReason: answer.stopReason, usage: answer.usage, costUsd: cost, costEstimated: !costKnown }
  const at = slot.records.push(paid) - 1
  const { parsed, checks } = checkAnswer(c, answer.text, reviewDiff, previous !== null)
  slot.records[at] = { ...paid, parsed, checks }
  o.log?.(`${c.set} ${c.id} run ${run}: ${parsed ? "parsed" : `not parsed (${checks.failure})`}, $${cost.toFixed(4)}`)
  return parsed
}

export async function runEval(o: RunOptions): Promise<EvalRun> {
  const pipelineOf = o.pipelineOf ?? fixturePipeline
  const slot: Slot = { stop: null, spent: 0, errors: 0, records: [] }
  const targets = o.cases.filter((c) => callsAna(c, pipelineOf))
  const snapshot = (): EvalRun => ({ model: o.model, maxTokens: o.maxTokens, runs: o.runs, budgetUsd: o.budgetUsd, spentUsd: slot.spent, stopped: slot.stop, records: [...slot.records] })
  let failed = false
  try {
    for (let run = 1; run <= o.runs && slot.stop === null; run++) {
      const live = new Map<string, ParsedReview | null>()
      for (const c of targets) {
        if (slot.stop !== null) break
        const previous = resolvePrevious(c, live)
        if (previous === undefined) {
          slot.records.push({ ...baseRecord(c, run), skipped: "previous_unparsed" })
          o.log?.(`${c.set} ${c.id} run ${run}: skipped, no parsed answer of ${c.previousFrom}`)
          continue
        }
        live.set(c.id, await oneCall(o, slot, c, run, previous))
        o.onProgress?.(snapshot())
      }
    }
  } catch (e) {
    failed = true
    throw e
  } finally {
    // A failed save here must not replace the exception that is already on its way out.
    try {
      o.onProgress?.(snapshot())
    } catch (e) {
      if (!failed) throw e
    }
  }
  return snapshot()
}
