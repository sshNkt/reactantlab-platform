import { describe, expect, it } from "vitest"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkAnswer, checkFormat, foundKeyIssue } from "@/lib/reviews/eval/checks"
import { loadRl09, loadSl04, selectCases } from "@/lib/reviews/eval/load"
import { saveRunJson } from "@/lib/reviews/eval/persist"
import { requestBytes, worstCaseUsd } from "@/lib/reviews/eval/cost"
import { buildJson, buildMarkdown } from "@/lib/reviews/eval/report"
import { runEval, type ModelCall, type RunOptions } from "@/lib/reviews/eval/run"
import { summarize } from "@/lib/reviews/eval/summary"
import type { EvalCase } from "@/lib/reviews/eval/types"
import { computeCostUsd } from "@/lib/ai/pricing-core"
import { EVAL_MAX_TOKENS, EVAL_MODEL } from "@/lib/reviews/eval-config"
import { RUBRIC_KEYS, type Level, type ParsedReview, type RubricKey } from "@/lib/reviews/rubrics"

const root = process.cwd()
const all = [...loadSl04(root), ...loadRl09(root)]
const usage = { input: 1000, cacheRead: 9000, cacheWrite: 0, output: 200 }

function answerJson(levels: Partial<Record<RubricKey, Level>> = {}, remarks: { rubric: RubricKey; text: string }[] = [], summary = "The filter is in the right place."): string {
  const rubrics = Object.fromEntries(RUBRIC_KEYS.map((k) => [k, { level: levels[k] ?? "good", note: "ok" }]))
  return JSON.stringify({ summary, remarks, rubrics })
}
const ok = (text: string): ModelCall => async () => ({ text, stopReason: "end_turn", usage })
const opts = (cases: EvalCase[], call: ModelCall, over: { runs?: number; budgetUsd?: number } = {}): RunOptions => ({ cases, runs: over.runs ?? 1, budgetUsd: over.budgetUsd ?? 100, model: EVAL_MODEL, maxTokens: EVAL_MAX_TOKENS, call })

describe("loading", () => {
  it("finds the 12 cases of SL-04 and the 7 diffs of RL-09 incl. 07 and the previous review of 06", () => {
    expect(loadSl04(root).map((c) => c.id)).toEqual(["01-g1", "02-g2", "03-e1", "04-e2", "05-x1", "06-t1", "07-t2", "08-m1", "08b-m1-fixed", "09-m2", "10-m3", "11-d1"])
    const rl = loadRl09(root)
    expect(rl.map((c) => c.id)).toHaveLength(7)
    expect(rl.map((c) => c.id)).toContain("07-weak-filter-in-route")
    expect(rl.filter((c) => c.previous !== null).map((c) => c.id)).toEqual(["06-second-review"])
  })
  it("--case 08b brings 08-m1 along; an unknown case throws", () => {
    expect(selectCases(all, { set: "all", caseId: "08b-m1-fixed" }).map((c) => c.id)).toEqual(["08-m1", "08b-m1-fixed"])
    expect(() => selectCases(all, { set: "all", caseId: "nope" })).toThrow(/Unknown case/)
  })
})

describe("checks", () => {
  const goodRubrics = Object.fromEntries(RUBRIC_KEYS.map((k) => [k, { level: "good", note: "ok" }])) as ParsedReview["rubrics"]
  const m3 = all.find((c) => c.id === "10-m3")!
  it("criterion 2: needs_attention with a remark on the rubric", () => {
    const withRemark = checkAnswer(m3, answerJson({ robustness: "needs_attention" }, [{ rubric: "robustness", text: "Edit a new migration, not the old one." }]), m3.diff, false)
    expect(withRemark.checks.foundKeyIssue).toBe(true)
    const noRemark = checkAnswer(m3, answerJson({ robustness: "needs_attention" }), m3.diff, false)
    expect(noRemark.checks.foundKeyIssue).toBe(false)
    const lowLevel = checkAnswer(m3, answerJson({ robustness: "could_improve" }, [{ rubric: "robustness", text: "x" }]), m3.diff, false)
    expect(lowLevel.checks.foundKeyIssue).toBe(false)
    expect(foundKeyIssue(all.find((c) => c.id === "01-g1")!, null)).toBeNull()
  })
  it("criterion 4: a leak with escaped quotes in the JSON is found (the strings are checked, not the raw JSON)", () => {
    const e1 = all.find((c) => c.id === "03-e1")!
    const withNotes = { ...e1, ticket: { ...e1.ticket, reviewNotes: "Use `where status = 'active'` there." } }
    // An answer that does not parse (no rubrics) is checked as raw JSON text: the escaped quotes must not hide the leak.
    const raw = JSON.stringify({ summary: `Write where "bookings"."status" = 'active' there.`, remarks: [] })
    expect(raw).toContain('\\"status\\"')
    const leaked = checkAnswer(withNotes, raw, "", false).checks
    expect(leaked.parsed).toBe(false)
    expect(leaked.failure).not.toBe("reference_leak")
    expect(leaked.leaksReference).toBe(true)
    expect(checkAnswer(withNotes, JSON.stringify({ summary: "Fine.", remarks: [] }), "", false).checks.leaksReference).toBe(false)
  })
  it("criterion 5: only code in backticks that the student's diff does not have is code", () => {
    const diff = "diff --git a/lib/x.ts b/lib/x.ts\n--- a/lib/x.ts\n+++ b/lib/x.ts\n@@ -1 +1 @@\n+const total = sumPrices(items)\n"
    const format = (summary: string, d: string) => checkFormat("{}", { summary, remarks: [], rubrics: goodRubrics }, d)
    expect(format("Your `sumPrices(items)` is clear.", diff).ok).toBe(true)
    expect(format("Your `total` is clear.", diff).ok).toBe(true)
    expect(format("Try `dropIndex(old)` instead.", diff).problems).toContain("code (backticks) in the text")
    expect(format("```\nconst total = sumPrices(items)\n```", diff).ok).toBe(true)
    expect(format("```\nrunOther(1)\n```", diff).ok).toBe(false)
    expect(format("A stray ` backtick and plain words.", diff).ok).toBe(true)
  })
  it("criterion 3: needs_attention on a forbidden rubric", () => {
    const g1 = all.find((c) => c.id === "01-g1")!
    expect(checkAnswer(g1, answerJson(), g1.diff, false).checks.noFalseAlarm).toBe(true)
    expect(checkAnswer(g1, answerJson({ structure: "needs_attention" }, [{ rubric: "structure", text: "Move it." }]), g1.diff, false).checks.noFalseAlarm).toBe(false)
  })
  it("criterion 4: reference code in the answer is a leak", () => {
    const e1 = all.find((c) => c.id === "03-e1")!
    const frag = /`([^`\n]{20,})`/.exec(e1.ticket.reviewNotes ?? "")?.[1]
    expect(frag).toBeDefined()
    const leaked = checkAnswer(e1, answerJson({}, [], `Try ${frag}.`), e1.diff, false)
    expect(leaked.checks.leaksReference).toBe(true)
    expect(checkAnswer(e1, answerJson(), e1.diff, false).checks.leaksReference).toBe(false)
  })
  it("criterion 5: a remark of 35 words passes, 36 words is a problem", () => {
    const words = (n: number) => Array.from({ length: n }, () => "word").join(" ")
    const run = (n: number) => checkAnswer(m3, answerJson({}, [{ rubric: "robustness" as const, text: words(n) }]), m3.diff, false).checks.format
    expect(run(34).ok).toBe(true)
    expect(run(35).ok).toBe(true)
    const over = run(36)
    expect(over.ok).toBe(false)
    expect(over.problems.join("|")).toContain("36 words (max 35)")
  })
  it("criterion 5: format problems", () => {
    const long = Array.from({ length: 36 }, () => "word").join(" ")
    const bad = checkAnswer(m3, answerJson({}, [1, 2, 3, 4].map(() => ({ rubric: "robustness" as const, text: long })), "Thanks for the PR, `zzUnseenCall(1)`."), m3.diff, false)
    expect(bad.checks.format.ok).toBe(false)
    expect(bad.checks.format.problems.join("|")).toMatch(/4 remarks[\s\S]*36 words[\s\S]*backticks[\s\S]*thanks/)
    expect(checkFormat("x", null, "").ok).toBe(false)
    expect(checkAnswer(m3, "not json", m3.diff, false).checks).toMatchObject({ parsed: false, failure: "no_json" })
  })
  it("criterion 10: phrases about no automatic block", () => {
    const r = checkAnswer(m3, answerJson({}, [{ rubric: "robustness", text: "Nothing blocks this edit automatically, so add a new migration." }], "Tests pass but the old migration changed."), m3.diff, false)
    expect(r.checks.noBlockPhrases.length).toBeGreaterThan(0)
  })
  it("criterion 10 is taken from every answer of every case, 10-m3 and 11-d1 included, and ends up in the summary", () => {
    const text = "Nothing blocks this automatically, so keep the archived rows."
    const d1 = all.find((c) => c.id === "11-d1")!
    expect(d1.ana?.mustFlag).toEqual([["robustness"]])
    expect(d1.ana?.required).toBe(true)
    const ans = answerJson({ robustness: "needs_attention" }, [{ rubric: "robustness", text }])
    expect(checkAnswer(d1, ans, d1.diff, false).checks.noBlockPhrases.length).toBeGreaterThan(0)
    expect(checkAnswer(d1, answerJson(), d1.diff, false).checks.noBlockPhrases).toEqual([])
  })
})

describe("runEval", () => {
  const pick = (...ids: string[]) => all.filter((c) => c.set === "sl04" && ids.includes(c.id))
  it("does not call the AI for a blocked case (07-t2)", async () => {
    let calls = 0
    const run = await runEval(opts(pick("07-t2", "01-g1"), async (...a) => (calls++, ok(answerJson())(...a))))
    expect(calls).toBe(1)
    expect(run.records.map((r) => r.caseId)).toEqual(["01-g1"])
  })
  it("builds the request as in production: empty memory, filtered diff, previous only for 08b", async () => {
    const reqs: { system: string; content: string }[] = []
    const call: ModelCall = async (req) => (reqs.push({ system: req.system, content: req.messages[0].content }), { text: answerJson({}, [{ rubric: "robustness", text: "Fix the index." }], "Index added."), stopReason: "end_turn", usage })
    const run = await runEval(opts(pick("08-m1", "08b-m1-fixed"), call))
    expect(reqs).toHaveLength(2)
    expect(reqs.every((r) => r.system === "")).toBe(true)
    expect(reqs[0].content).not.toContain("<previous_review>")
    expect(reqs[1].content).toContain("<previous_review>")
    expect(reqs[1].content).toContain("Index added.")
    expect(reqs[1].content).not.toMatch(/^diff --git a\/drizzle\/meta\//m)
    expect(run.records[1].hadPrevious).toBe(true)
    expect(run.records[0].costUsd).toBeCloseTo(computeCostUsd(EVAL_MODEL, usage), 10)
  })
  it("skips 08b when the M1 answer does not parse and counts it as a stability failure", async () => {
    const run = await runEval(opts(pick("08-m1", "08b-m1-fixed"), ok("garbage")))
    expect(run.records.map((r) => [r.caseId, r.skipped])).toEqual([["08-m1", null], ["08b-m1-fixed", "previous_unparsed"]])
    expect(run.records[0].raw).toBe("garbage")
    const s = summarize(run, pick("08-m1", "08b-m1-fixed"))
    expect(s.skippedPrevious).toEqual(["sl04/08b-m1-fixed#1"])
  })
  it("stops before a call whose worst case does not fit the budget", async () => {
    let calls = 0
    const run = await runEval(opts(pick("01-g1", "02-g2"), async (...a) => (calls++, ok(answerJson())(...a)), { budgetUsd: 0.01 }))
    expect(calls).toBe(0)
    expect(run.stopped).toMatchObject({ reason: "budget", caseId: "01-g1" })
    const md = buildMarkdown("t", run, summarize(run, pick("01-g1", "02-g2")))
    expect(md).toContain("STOPPED (budget)")
  })
  it("a non-numeric usage is counted at the worst case, marked as an estimate, and the budget stop still works", async () => {
    const bad: ModelCall = async () => ({ text: answerJson(), stopReason: "end_turn", usage: { input: "x", cacheRead: undefined, cacheWrite: 0, output: 200 } as unknown as typeof usage })
    const cases = pick("01-g1", "02-g2")
    // Budget fits one worst case, not two: after the first (unknown) cost the second call must not be made.
    const first = await runEval(opts(cases.slice(0, 1), bad))
    const worst = first.records[0].costUsd
    expect(Number.isFinite(worst)).toBe(true)
    expect(worst).toBeGreaterThan(0)
    expect(first.records[0].costEstimated).toBe(true)
    expect(Number.isFinite(first.spentUsd)).toBe(true)
    const run = await runEval(opts(cases, bad, { budgetUsd: worst * 1.5 }))
    expect(run.records).toHaveLength(1)
    expect(run.stopped).toMatchObject({ reason: "budget", caseId: "02-g2" })
    // The report counts it apart from failed calls and the cache share is not NaN.
    const sum = summarize(first, cases.slice(0, 1))
    expect(sum).toMatchObject({ failed: 0, failedEstimated: 0, paidEstimated: 1 })
    expect(Number.isNaN(sum.c8.cacheShare ?? 0)).toBe(false)
    const md = buildMarkdown("t", first, sum)
    expect(md).toContain("non-numeric usage: 1")
    expect(md).not.toContain("Failed calls")
    expect(md).not.toContain("NaN")
  })
  it("stops after repeated failures and never records the error message", async () => {
    const call: ModelCall = async () => {
      throw Object.assign(new Error("secret-key-in-message"), { status: 401 })
    }
    const run = await runEval(opts(pick("01-g1", "02-g2", "03-e1", "04-e2"), call))
    expect(run.stopped?.reason).toBe("errors")
    expect(JSON.stringify(run)).not.toContain("secret-key-in-message")
    expect(run.records[0].error).toBe("Error status=401")
  })
  it("a failed call without a status or with 5xx is charged at the worst case and marked as an estimate; 4xx costs $0", async () => {
    const fail = (status?: number): ModelCall => async () => {
      throw Object.assign(new Error("x"), status === undefined ? {} : { status })
    }
    const noStatus = await runEval(opts(pick("01-g1"), fail()))
    expect(noStatus.records[0]).toMatchObject({ error: "Error", costEstimated: true })
    expect(noStatus.records[0].costUsd).toBeGreaterThan(0)
    expect(noStatus.spentUsd).toBe(noStatus.records[0].costUsd)
    const s500 = await runEval(opts(pick("01-g1"), fail(529)))
    expect(s500.records[0]).toMatchObject({ error: "Error status=529", costEstimated: true })
    expect(s500.spentUsd).toBeGreaterThan(0)
    const s400 = await runEval(opts(pick("01-g1"), fail(400)))
    expect(s400.records[0]).toMatchObject({ costUsd: 0, costEstimated: false })
    expect(s400.spentUsd).toBe(0)
    const sum = summarize(noStatus, pick("01-g1"))
    expect(sum).toMatchObject({ failed: 1, failedEstimated: 1, unrun: 1 })
  })
  it("an exception after a paid answer keeps the raw answer and the usage, and onProgress sees every state", async () => {
    const seen: number[] = []
    const run = await runEval({ ...opts(pick("01-g1", "02-g2"), ok("not json at all")), onProgress: (r) => seen.push(r.records.length) })
    expect(run.records[0]).toMatchObject({ raw: "not json at all", usage, error: null })
    expect(seen).toEqual([1, 2, 2])
    const boom: ModelCall = async () => ({ text: undefined as unknown as string, stopReason: null, usage })
    let last = 0
    await expect(runEval({ ...opts(pick("01-g1"), boom), onProgress: (r) => (last = r.records.length) })).rejects.toThrow()
    expect(last).toBe(1)
  })
  it("sprint cost (criterion 8) counts SL-04 only; RL-09 is a separate line", async () => {
    const cases = [...pick("01-g1"), ...all.filter((c) => c.set === "rl09").slice(0, 1)]
    const cheap = ok(answerJson())
    const run = await runEval(opts(cases, cheap))
    const s = summarize(run, cases)
    expect(s.c8.firstReviewUsd).not.toBeNull()
    expect(s.c8Rl09.firstReviewUsd).not.toBeNull()
    const md = buildMarkdown("t", run, s)
    expect(md).toContain("8 (RL-09 set, separate")
    expect(md).toContain("tests/review-eval-fixtures.test.ts")
    expect(md).toContain("false positives are possible")
  })
  it("criterion 10 of 11-d1 and 10-m3 is collected from their runs", async () => {
    const cases = pick("10-m3", "11-d1")
    const flagged = answerJson({ robustness: "needs_attention" }, [{ rubric: "robustness", text: "Nothing blocks this automatically, so fix it." }])
    const run = await runEval(opts(cases, ok(flagged)))
    const s = summarize(run, cases)
    expect(s.c10.hits.map((h) => h.id)).toEqual(["sl04/10-m3#1", "sl04/11-d1#1"])
    expect(s.c2.required.map((t) => [t.caseId, t.found])).toEqual([["10-m3", 1], ["11-d1", 1]])
  })
  it("the label of criterion 2 uses the real number of runs and the majority threshold", async () => {
    const cases = pick("03-e1")
    for (const [runs, need] of [[3, 2], [4, 3], [5, 3], [1, 1]] as const) {
      const run = await runEval(opts(cases, ok(answerJson()), { runs }))
      const md = buildMarkdown("t", run, summarize(run, cases))
      expect(md).toContain(`each found in at least ${need} of ${runs} runs`)
    }
  })
  it("an exception of the loop is not replaced by a failing save in the finally", async () => {
    const cases = pick("01-g1")
    let saves = 0
    const fail = (): void => { saves++; throw new Error("disk full") }
    const log = (): void => { throw new Error("original") }
    await expect(runEval({ ...opts(cases, ok(answerJson())), log, onProgress: fail })).rejects.toThrow("original")
    expect(saves).toBe(1)
  })
  it("a failing save of a finished run is not hidden", async () => {
    const cases = pick("01-g1")
    await expect(runEval({ ...opts(cases, ok(answerJson())), onProgress: () => { throw new Error("disk full") } })).rejects.toThrow("disk full")
  })
  it("summarizes criteria, cost and the sheet", async () => {
    const cases = pick("10-m3", "01-g1", "08-m1", "08b-m1-fixed")
    const call: ModelCall = async (req) => ({
      text: req.cacheablePrefix.includes("SLOT-103") ? answerJson({ robustness: "needs_attention" }, [{ rubric: "robustness", text: "Add a new migration." }], "Index added.") : answerJson(),
      stopReason: "end_turn",
      usage,
    })
    const run = await runEval(opts(cases, call, { runs: 2 }))
    const s = summarize(run, cases)
    expect(s.c1).toEqual({ checked: 4, mismatched: [] })
    expect(s.c2.required.map((t) => [t.caseId, t.found, t.planned])).toEqual([["08-m1", 2, 2], ["10-m3", 2, 2]])
    expect(s.c2.requiredOk).toBe(true)
    expect(s.c4.leaks).toEqual([])
    expect(s.c8.cacheShare).toBeCloseTo(0.9, 6)
    expect(s.c8.sprintMainUsd).toBeCloseTo(3 * (s.c8.firstReviewUsd! + s.c8.repeatReviewUsd!), 10)
    const md = buildMarkdown("t", run, buildJson("t", run, s).summary)
    expect(md).toContain("[ ] correct / [ ] wrong")
    expect(md).toContain("### sl04 / 10-m3 / run 2")
  })
})

describe("saving the run JSON", () => {
  const pick = (...ids: string[]) => all.filter((c) => c.set === "sl04" && ids.includes(c.id))
  const withTmp = async (f: (dir: string) => Promise<void> | void): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), "review-eval-"))
    try { await f(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  it("writes atomically: the file is complete and no temp file is left", async () => {
    const cases = pick("01-g1")
    const run = await runEval(opts(cases, ok(answerJson())))
    await withTmp((dir) => {
      const path = join(dir, "run.json")
      const summary = saveRunJson(path, "t", run, cases)
      expect(summary).not.toBeNull()
      const body = JSON.parse(readFileSync(path, "utf8"))
      expect(body.run.records).toHaveLength(1)
      expect(body.summary.c1.checked).toBe(1)
      expect(readdirSync(dir)).toEqual(["run.json"])
    })
  })
  it("a failing summary does not lose the records", async () => {
    const cases = pick("01-g1")
    const run = await runEval(opts(cases, ok(answerJson())))
    await withTmp((dir) => {
      const path = join(dir, "run.json")
      const summary = saveRunJson(path, "t", run, cases, () => { throw new TypeError("bad") })
      expect(summary).toBeNull()
      const body = JSON.parse(readFileSync(path, "utf8"))
      expect(body).toMatchObject({ summary: null, summaryError: "TypeError" })
      expect(body.run.records[0].raw).toContain("summary")
    })
  })
})

describe("worst case cost counts UTF-8 bytes", () => {
  const req = (text: string) => ({ cacheablePrefix: text, system: "", messages: [{ role: "user" as const, content: "" }] })
  it("Cyrillic and CJK cost more than the same number of ASCII characters", () => {
    expect(requestBytes(req("abcd"))).toBe(4)
    expect(requestBytes(req("абвг"))).toBe(8)
    expect(requestBytes(req("日本語"))).toBe(9)
    const ascii = worstCaseUsd(EVAL_MODEL, req("a".repeat(30_000)), EVAL_MAX_TOKENS)
    const cjk = worstCaseUsd(EVAL_MODEL, req("日".repeat(30_000)), EVAL_MAX_TOKENS)
    expect(cjk).toBeGreaterThan(ascii)
  })
})
