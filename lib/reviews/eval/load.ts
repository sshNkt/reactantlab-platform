// Loads the cases of the evaluation from the fixtures (files only, no network). New cases of SL-04 are found by their directory.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { RUBRIC_KEYS, type PreviousReview, type TicketContent } from "../rubrics.ts"
import type { EvalCase, ExpectedAna, Pipeline } from "./types.ts"

const readJson = <T>(...parts: string[]): T => JSON.parse(readFileSync(join(...parts), "utf8")) as T

type CaseFile = { id: string; ticket: string; previousFrom?: string; expected: { pipeline: Pipeline; ana?: ExpectedAna } }

function assertRubrics(id: string, ana: ExpectedAna): void {
  const known = new Set<string>(RUBRIC_KEYS)
  for (const k of [...ana.mustFlag.flat(), ...ana.mustNotFlag]) if (!known.has(k)) throw new Error(`${id}: unknown rubric ${k}`)
}

/** The cases of SL-04: every directory of `review-eval` except `tickets`, sorted by name (08-m1 comes before 08b). */
export function loadSl04(root: string): EvalCase[] {
  const dir = join(root, "tests", "fixtures", "review-eval")
  const ids = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "tickets")
    .map((d) => d.name)
    .sort()
  return ids.map((id) => {
    const c = readJson<CaseFile>(dir, id, "case.json")
    if (c.id !== id) throw new Error(`${id}: case.json has id ${c.id}`)
    if (c.expected.ana) assertRubrics(id, c.expected.ana)
    return {
      set: "sl04",
      id,
      ticket: readJson<TicketContent>(dir, "tickets", `${c.ticket}.json`),
      diff: readFileSync(join(dir, id, "pr.diff"), "utf8"),
      previous: null,
      previousFrom: c.previousFrom ?? null,
      expectedPipeline: c.expected.pipeline,
      ana: c.expected.ana ?? null,
    }
  })
}

/** The cases of RL-09: every `*.diff` of `tests/fixtures/reviews`; `NN-previous.json` is the previous review of the diff `NN-...`. */
export function loadRl09(root: string): EvalCase[] {
  const dir = join(root, "tests", "fixtures", "reviews")
  const ticket = readJson<TicketContent>(dir, "ticket.json")
  const names = readdirSync(dir).filter((f) => f.endsWith(".diff")).map((f) => f.slice(0, -".diff".length)).sort()
  return names.map((id) => {
    const previousFile = join(dir, `${id.slice(0, 2)}-previous.json`)
    return {
      set: "rl09",
      id,
      ticket,
      diff: readFileSync(join(dir, `${id}.diff`), "utf8"),
      previous: existsSync(previousFile) ? readJson<PreviousReview>(previousFile) : null,
      previousFrom: null,
      expectedPipeline: null,
      ana: null,
    }
  })
}

export type SetName = "sl04" | "rl09" | "all"

/** Does this case call Ana? `pipelineOf` gives the verdict of the pipeline (in production: decideBlock + planReview); a case that is not `pending` is not sent to the AI. */
export const callsAna = (c: EvalCase, pipelineOf: (c: EvalCase) => Pipeline): boolean => pipelineOf(c).status === "pending"

/** Default pipeline of a case: the fixture's expectation (tests/review-eval-fixtures.test.ts keeps it equal to decideBlock + planReview). RL-09 cases are always reviewed. */
export const fixturePipeline = (c: EvalCase): Pipeline => c.expectedPipeline ?? { verdict: "approve", blockReason: null, status: "pending" }

export function selectCases(all: EvalCase[], opts: { set: SetName; caseId: string | null }): EvalCase[] {
  const inSet = all.filter((c) => opts.set === "all" || c.set === opts.set)
  if (opts.caseId === null) return inSet
  const want = new Set<string>([opts.caseId])
  const byId = new Map(all.map((c) => [c.id, c]))
  // A case that needs the live answer of another one brings that one along.
  for (const id of want) {
    const from = byId.get(id)?.previousFrom
    if (from) want.add(from)
  }
  const picked = all.filter((c) => want.has(c.id))
  if (!picked.some((c) => c.id === opts.caseId)) throw new Error(`Unknown case: ${opts.caseId}`)
  return picked
}
