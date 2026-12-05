// Pure types of the review evaluation (RL-19). Imports carry the .ts extension so that scripts/review-eval.ts runs under plain node.
import type { ModelId, Usage } from "../../ai/pricing-core.ts"
import type { ParseFailure } from "../parse.ts"
import type { ParsedReview, PreviousReview, RubricKey, TicketContent } from "../rubrics.ts"

export type EvalSet = "sl04" | "rl09"

export type Pipeline = { verdict: string; blockReason: string | null; status: string }

/** `expected.ana` of a case.json of SL-04. */
export type ExpectedAna = { mustFlag: RubricKey[][]; mustNotFlag: RubricKey[]; keyIssue: string; required: boolean }

export type EvalCase = {
  set: EvalSet
  id: string
  ticket: TicketContent
  diff: string
  /** A fixed previous review (RL-09 06); a live one comes from `previousFrom`. */
  previous: PreviousReview | null
  /** The case whose parsed answer of the same run is the previous review. */
  previousFrom: string | null
  /** The pipeline verdict of the fixture (`expected.pipeline`); RL-09 cases have none and go to the AI. */
  expectedPipeline: Pipeline | null
  ana: ExpectedAna | null
}

export type ApiUsage = Usage

/** What the transport returns for one request. */
export type ModelAnswer = { text: string; stopReason: string | null; usage: Usage }

/** Results of the automatic checks of one answer. `null` = not applicable to this case. */
export type FormatCheck = { ok: boolean; problems: string[] }
export type AnswerChecks = {
  parsed: boolean
  failure: ParseFailure | "no_call" | null
  leaksReference: boolean
  /** Criterion 2: every `mustFlag` group has a rubric at needs_attention with a remark on it. */
  foundKeyIssue: boolean | null
  /** Criterion 3: no needs_attention on a `mustNotFlag` rubric. */
  noFalseAlarm: boolean | null
  format: FormatCheck
  /** Criterion 10: phrases saying there is no automatic block (for the owner to read). */
  noBlockPhrases: string[]
}

export type CallRecord = {
  set: EvalSet
  caseId: string
  run: number
  /** Why there is no call: `previous_unparsed` (08b without a live M1 answer). */
  skipped: "previous_unparsed" | null
  /** Safe label of a failed call (class and status only). */
  error: string | null
  raw: string | null
  stopReason: string | null
  usage: Usage | null
  costUsd: number
  /** True when the worst case was counted instead of a real price: the call failed without a 4xx status, or it was answered with a usage that is not numeric. */
  costEstimated: boolean
  hadPrevious: boolean
  parsed: ParsedReview | null
  checks: AnswerChecks
}

export type StopInfo = { reason: "budget" | "errors"; set: EvalSet; caseId: string; run: number; spentUsd: number; worstCaseUsd: number }

export type EvalRun = {
  model: ModelId
  maxTokens: number
  runs: number
  budgetUsd: number
  spentUsd: number
  stopped: StopInfo | null
  records: CallRecord[]
}
