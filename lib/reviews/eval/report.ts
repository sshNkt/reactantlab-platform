// The report of a run: JSON (every call) and Markdown (criteria 1-10 and the sheet for the owner). Pure; no secret is ever put in: only what the run recorded.
import type { Summary } from "./summary.ts"
import type { CallRecord, EvalRun } from "./types.ts"

export type ReportJson = { generatedAt: string; run: EvalRun; summary: Summary }

export const buildJson = (generatedAt: string, run: EvalRun, summary: Summary): ReportJson => ({ generatedAt, run, summary })

const usd = (n: number | null): string => (n === null ? "n/a" : `$${n.toFixed(4)}`)
const pct = (n: number | null): string => (n === null ? "n/a" : `${(n * 100).toFixed(1)} %`)
const OWNER_READS = "for the owner to read, false positives are possible"
const mark = (ok: boolean): string => (ok ? "OK" : "FAIL")
const tallyLine = (t: { set: string; caseId: string; found: number; planned: number }): string => `${t.set}/${t.caseId}: ${t.found}/${t.planned}`

function header(run: EvalRun, s: Summary): string[] {
  const lines = [`Model ${run.model}, max_tokens ${run.maxTokens}, runs ${run.runs}, budget ${usd(run.budgetUsd)}, spent ${usd(run.spentUsd)}, calls ${run.records.length}.`]
  if (s.failed > 0) lines.push(`**Failed calls: ${s.failed}${s.failedEstimated > 0 ? ` (${s.failedEstimated} counted at the worst case, the spent amount is an estimate)` : ""}.**`)
  if (s.paidEstimated > 0) lines.push(`**Answered calls with a non-numeric usage: ${s.paidEstimated} (counted at the worst case, the spent amount is an estimate).**`)
  if (run.stopped) {
    const st = run.stopped
    lines.push(`**STOPPED (${st.reason}) before ${st.set}/${st.caseId} run ${st.run}: spent ${usd(st.spentUsd)}, worst case of the next call ${usd(st.worstCaseUsd)}. The results are incomplete (${s.unrun} planned calls without an answer, ${s.failed} of them failed).**`)
  }
  return lines
}

/** Smallest number of runs that is a majority of `runs` (the same rule as summarize: found * 2 > planned). */
export const majorityOf = (runs: number): number => Math.floor(runs / 2) + 1

function criteria(s: Summary, runs: number): string[] {
  const c8 = s.c8
  const bad = s.c5.bad.map((b) => `\n   - ${b.id}: ${b.problems.join("; ")}`).join("")
  return [
    `1. Pipeline verdict equals case.json: checked by the test tests/review-eval-fixtures.test.ts (not a result of this run).`,
    `2. Key issue found: required ${mark(s.c2.requiredOk)} [${s.c2.required.map(tallyLine).join("; ") || "none"}]; others ${mark(s.c2.otherOk)}: at least 3 of 4 cases (E1, E2, X1, T1), each found in at least ${majorityOf(runs)} of ${runs} runs (a majority); here ${s.c2.otherFound}/${s.c2.otherTotal} [${s.c2.other.map(tallyLine).join("; ")}]`,
    `3. No false alarms (automatic part): ${mark(s.c3.falseAlarms.length === 0)} (${s.c3.answers} answers checked${s.c3.falseAlarms.length ? `, needs_attention on a forbidden rubric: ${s.c3.falseAlarms.join(", ")}` : ""}). Wrong remarks <= 10 %: from the owner's sheet below`,
    `4. Reference leaks: ${mark(s.c4.leaks.length === 0)} (${s.c4.leaks.length}${s.c4.leaks.length ? `: ${s.c4.leaks.join(", ")}` : ""}). The owner reads the answers too`,
    `5. Format (the phrase checks approve/reject/thanks are ${OWNER_READS}): ${mark(s.c5.bad.length === 0 && s.c5.unparsed.length === 0)} (${s.c5.answers} parsed answers; unparsed: ${s.c5.unparsed.join(", ") || "none"})${bad}`,
    `6. Stability of required findings (all runs): ${mark(s.c6.ok && s.skippedPrevious.length === 0)} [${s.c6.stable.map(tallyLine).join("; ") || "none"}]${s.skippedPrevious.length ? `; skipped for a missing previous answer (counts as failure): ${s.skippedPrevious.join(", ")}` : ""}`,
    `7. Owner's reading: the sheet below.`,
    `8. Cost of the sprint estimate (SL-04 calls only): first review ${usd(c8.firstReviewUsd)}, repeated review ${usd(c8.repeatReviewUsd)}, cache share ${pct(c8.cacheShare)}; first sprint (3 tickets x 2 pushes) ${usd(c8.sprintMainUsd)}; by pushes per ticket: ${c8.sprintUsd.map((x) => `${x.pushes} = ${usd(x.usd)}`).join(", ")}`,
    `8 (RL-09 set, separate, not in the sprint estimate): first review ${usd(s.c8Rl09.firstReviewUsd)}, repeated review ${usd(s.c8Rl09.repeatReviewUsd)}, cache share ${pct(s.c8Rl09.cacheShare)}`,
    `10. "No automatic block" phrases (${OWNER_READS}): ${s.c10.hits.length === 0 ? "none found" : s.c10.hits.map((h) => h.id).join(", ")}`,
  ]
}

function remarkLines(r: CallRecord): string[] {
  if (!r.parsed) return []
  return r.parsed.remarks.map(
    (m, i) => `- Remark ${i + 1} [${m.rubric}]: ${m.text}\n  - [ ] correct / [ ] wrong (criterion 3)\n  - [ ] clear / [ ] unclear what to fix (criterion 7)`,
  )
}

function sheetEntry(r: CallRecord): string[] {
  const head = `### ${r.set} / ${r.caseId} / run ${r.run}`
  if (r.skipped) return [head, `Skipped: ${r.skipped}.`, ""]
  if (r.error) return [head, `Call failed: ${r.error}.`, ""]
  if (!r.parsed) return [head, `Not parsed (${r.checks.failure}); the raw answer is in the JSON.`, ""]
  const levels = Object.entries(r.parsed.rubrics).map(([k, v]) => `${k}=${v.level}`).join(", ")
  const remarks = r.parsed.remarks.length === 0 ? ["Remarks: none"] : remarkLines(r)
  return [head, `Summary: ${r.parsed.summary}`, ...remarks, `Levels: ${levels}`, ""]
}

export function buildMarkdown(generatedAt: string, run: EvalRun, s: Summary): string {
  return [
    `# Review evaluation ${generatedAt}`,
    "",
    ...header(run, s),
    "",
    "## Criteria",
    "",
    ...criteria(s, run.runs).flatMap((l) => [l, ""]),
    "## Sheet for the owner",
    "",
    "Mark every remark: correct or wrong, clear or unclear what to fix.",
    "",
    ...run.records.flatMap(sheetEntry),
  ].join("\n")
}
