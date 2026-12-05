// Summary of a run by the criteria 1-10 of RL-19. Pure.
import { cacheShare, mean, PUSHES_MAIN, PUSHES_RANGE, sprintCostUsd } from "./cost.ts"
import { callsAna, fixturePipeline } from "./load.ts"
import type { CallRecord, EvalCase, EvalRun, Pipeline } from "./types.ts"

export type CaseTally = { set: string; caseId: string; planned: number; found: number; ok: number }

export type CostSummary = {
  firstReviewUsd: number | null
  repeatReviewUsd: number | null
  cacheShare: number | null
  sprintUsd: { pushes: number; usd: number | null }[]
  sprintMainUsd: number | null
}

export type Summary = {
  /** 1: the pipeline verdict equals `expected.pipeline` for every SL-04 case. */
  c1: { checked: number; mismatched: string[] }
  /** 2: required cases found in every run; other cases found in most runs, at least 3 of 4 cases (75 %). */
  c2: { required: CaseTally[]; other: CaseTally[]; requiredOk: boolean; otherFound: number; otherTotal: number; otherOk: boolean }
  /** 3: no needs_attention on a forbidden rubric. The share of wrong remarks comes from the owner's sheet. */
  c3: { answers: number; falseAlarms: string[] }
  /** 4: references leaked. */
  c4: { leaks: string[] }
  /** 5: format. */
  c5: { answers: number; bad: { id: string; problems: string[] }[]; unparsed: string[] }
  /** 6: required findings in all runs. */
  c6: { stable: CaseTally[]; ok: boolean }
  /** 8: cost of the sprint: SL-04 calls only. */
  c8: CostSummary
  /** 8, RL-09: the other set, a separate line (not part of the sprint estimate). */
  c8Rl09: CostSummary
  /** Calls that failed (no answer) and failed calls whose cost is an estimate (worst case). */
  failed: number
  failedEstimated: number
  /** Answered calls whose usage was not numeric (counted at the worst case). */
  paidEstimated: number
  /** 10: for the owner to read. */
  c10: { hits: { id: string; phrases: string[] }[] }
  /** Cases that were planned but not run because of the stop; and the skipped 08b-style runs (stability failure). */
  skippedPrevious: string[]
  /** Planned calls without an answer: failed ones and the ones not made because of the stop (skipped ones are in `skippedPrevious`). */
  unrun: number
}

const label = (r: CallRecord): string => `${r.set}/${r.caseId}#${r.run}`
const answered = (r: CallRecord): boolean => r.skipped === null && r.error === null

function tally(cases: EvalCase[], records: CallRecord[], runs: number): CaseTally[] {
  return cases.map((c) => {
    const mine = records.filter((r) => r.set === c.set && r.caseId === c.id)
    const found = mine.filter((r) => r.checks.foundKeyIssue === true).length
    return { set: c.set, caseId: c.id, planned: runs, found, ok: mine.length }
  })
}

function costSummary(records: CallRecord[]): CostSummary {
  const paid = records.filter((r) => r.usage !== null)
  const first = mean(paid.filter((r) => !r.hadPrevious).map((r) => r.costUsd))
  const repeat = mean(paid.filter((r) => r.hadPrevious).map((r) => r.costUsd))
  const usd = (pushes: number): number | null => (first === null || repeat === null ? null : sprintCostUsd(first, repeat, pushes))
  return {
    firstReviewUsd: first,
    repeatReviewUsd: repeat,
    cacheShare: cacheShare(paid.flatMap((r) => (r.usage ? [r.usage] : []))),
    sprintUsd: PUSHES_RANGE.map((pushes) => ({ pushes, usd: usd(pushes) })),
    sprintMainUsd: usd(PUSHES_MAIN),
  }
}

/** Criterion 1 over the SL-04 cases: the verdict of the pipeline (`pipelineOf`) against `expected.pipeline`. */
function criterion1(cases: EvalCase[], pipelineOf: (c: EvalCase) => Pipeline): Summary["c1"] {
  const sl = cases.filter((c) => c.expectedPipeline !== null)
  const same = (a: Pipeline, b: Pipeline): boolean => a.verdict === b.verdict && a.blockReason === b.blockReason && a.status === b.status
  const mismatched = sl.filter((c) => !same(pipelineOf(c), c.expectedPipeline as Pipeline)).map((c) => c.id)
  return { checked: sl.length, mismatched }
}

export function summarize(run: EvalRun, cases: EvalCase[], pipelineOf: (c: EvalCase) => Pipeline = fixturePipeline): Summary {
  const rs = run.records
  const reviewed = cases.filter((c) => callsAna(c, pipelineOf))
  const withKey = reviewed.filter((c) => (c.ana?.mustFlag.length ?? 0) > 0)
  const requiredCases = withKey.filter((c) => c.ana?.required === true)
  const otherCases = withKey.filter((c) => c.ana?.required !== true)
  const required = tally(requiredCases, rs, run.runs)
  const other = tally(otherCases, rs, run.runs)
  const otherFound = other.filter((t) => t.found * 2 > t.planned).length
  const parsedRecords = rs.filter((r) => r.checks.parsed)
  return {
    c1: criterion1(cases, pipelineOf),
    c2: {
      required,
      other,
      requiredOk: required.every((t) => t.found === t.planned),
      otherFound,
      otherTotal: other.length,
      otherOk: other.length === 0 || otherFound * 4 >= other.length * 3,
    },
    c3: { answers: rs.filter((r) => r.checks.noFalseAlarm !== null).length, falseAlarms: rs.filter((r) => r.checks.noFalseAlarm === false).map(label) },
    c4: { leaks: rs.filter((r) => r.checks.leaksReference).map(label) },
    c5: {
      answers: parsedRecords.length,
      bad: parsedRecords.filter((r) => !r.checks.format.ok).map((r) => ({ id: label(r), problems: r.checks.format.problems })),
      unparsed: rs.filter((r) => answered(r) && !r.checks.parsed).map((r) => `${label(r)} (${r.checks.failure})`),
    },
    c6: { stable: required, ok: required.every((t) => t.found === t.planned) },
    c8: costSummary(rs.filter((r) => r.set === "sl04")),
    c8Rl09: costSummary(rs.filter((r) => r.set === "rl09")),
    failed: rs.filter((r) => r.error !== null).length,
    failedEstimated: rs.filter((r) => r.error !== null && r.costEstimated).length,
    /** Answered calls whose usage was not numeric: counted at the worst case. */
    paidEstimated: rs.filter((r) => r.error === null && r.costEstimated).length,
    c10: { hits: rs.filter((r) => r.checks.noBlockPhrases.length > 0).map((r) => ({ id: label(r), phrases: r.checks.noBlockPhrases })) },
    skippedPrevious: rs.filter((r) => r.skipped !== null).map(label),
    unrun: reviewed.length * run.runs - rs.filter((r) => answered(r) || r.skipped !== null).length,
  }
}
