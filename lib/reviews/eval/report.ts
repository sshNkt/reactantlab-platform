// The report of a run: JSON (every call) and Markdown (criteria 1-10 and the sheet for the owner). Pure; no secret is ever put in: only what the run recorded.
import type { Summary } from "./summary.ts"
import type { CallRecord, EvalRun } from "./types.ts"

export type ReportJson = { generatedAt: string; run: EvalRun; summary: Summary }

export const buildJson = (generatedAt: string, run: EvalRun, summary: Summary): ReportJson => ({ generatedAt, run, summary })

const usd = (n: number | null): string => (n === null ? "n/a" : `$${n.toFixed(4)}`)
const pct = (n: number | null): string => (n === null ? "n/a" : `${(n * 100).toFixed(1)} %`)
const mark = (ok: boolean): string => (ok ? "OK" : "FAIL")
const tallyLine = (t: { set: string; caseId: string; found: number; planned: number }): string => `${t.set}/${t.caseId}: ${t.found}/${t.planned}`

function header(run: EvalRun, s: Summary): string[] {
  const lines = [`Model ${run.model}, max_tokens ${run.maxTokens}, runs ${run.runs}, budget ${usd(run.budgetUsd)}, spent ${usd(run.spentUsd)}, calls ${run.records.length}.`]
  if (run.stopped) {
    const st = run.stopped
    lines.push(`**STOPPED (${st.reason}) before ${st.set}/${st.caseId} run ${st.run}: spent ${usd(st.spentUsd)}, worst case of the next call ${usd(st.worstCaseUsd)}. The results are incomplete (${s.unrun} calls not made).**`)
  }
  return lines
}

function criteria(s: Summary): string[] {
  const c8 = s.c8
  const bad = s.c5.bad.map((b) => `\n   - ${b.id}: ${b.problems.join("; ")}`).join("")
  return [
    `1. Pipeline verdict equals case.json: ${mark(s.c1.mismatched.length === 0)} (${s.c1.checked - s.c1.mismatched.length}/${s.c1.checked}${s.c1.mismatched.length ? `, differs: ${s.c1.mismatched.join(", ")}` : ""})`,
    `2. Key issue found: required ${mark(s.c2.requiredOk)} [${s.c2.required.map(tallyLine).join("; ") || "none"}]; others ${mark(s.c2.otherOk)} (${s.c2.otherFound}/${s.c2.otherTotal} cases found in most runs) [${s.c2.other.map(tallyLine).join("; ")}]`,
    `3. No false alarms (automatic part): ${mark(s.c3.falseAlarms.length === 0)} (${s.c3.answers} answers checked${s.c3.falseAlarms.length ? `, needs_attention on a forbidden rubric: ${s.c3.falseAlarms.join(", ")}` : ""}). Wrong remarks <= 10 %: from the owner's sheet below`,
    `4. Reference leaks: ${mark(s.c4.leaks.length === 0)} (${s.c4.leaks.length}${s.c4.leaks.length ? `: ${s.c4.leaks.join(", ")}` : ""}). The owner reads the answers too`,
    `5. Format: ${mark(s.c5.bad.length === 0 && s.c5.unparsed.length === 0)} (${s.c5.answers} parsed answers; unparsed: ${s.c5.unparsed.join(", ") || "none"})${bad}`,
    `6. Stability of required findings (all runs): ${mark(s.c6.ok && s.skippedPrevious.length === 0)} [${s.c6.stable.map(tallyLine).join("; ") || "none"}]${s.skippedPrevious.length ? `; skipped for a missing previous answer (counts as failure): ${s.skippedPrevious.join(", ")}` : ""}`,
    `7. Owner's reading: the sheet below.`,
    `8. Cost: first review ${usd(c8.firstReviewUsd)}, repeated review ${usd(c8.repeatReviewUsd)}, cache share ${pct(c8.cacheShare)}; first sprint (3 tickets x 2 pushes) ${usd(c8.sprintMainUsd)}; by pushes per ticket: ${c8.sprintUsd.map((x) => `${x.pushes} = ${usd(x.usd)}`).join(", ")}`,
    `10. "No automatic block" phrases (for the owner to read): ${s.c10.hits.length === 0 ? "none found" : s.c10.hits.map((h) => h.id).join(", ")}`,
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
    ...criteria(s).flatMap((l) => [l, ""]),
    "## Sheet for the owner",
    "",
    "Mark every remark: correct or wrong, clear or unclear what to fix.",
    "",
    ...run.records.flatMap(sheetEntry),
  ].join("\n")
}
