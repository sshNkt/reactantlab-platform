/** Fields of a grade report that the status derivation needs (the full parser comes with the report validation). */
export type GradeCriterion = { suite: string; status: "passed" | "failed" | "skipped" }
export type GradeErrorKind = "build_failed" | "server_failed" | "unknown_ticket" | "internal" | "no_tests"
export type GradeReportLike = {
  ticket: string | null
  error: { kind: GradeErrorKind; message: string } | null
  criteria: readonly GradeCriterion[]
}
/** `no_report` is known only to the platform (no artifact or an invalid report); the reference never writes it. */
export type DerivedErrorKind = GradeErrorKind | "no_report"
export type DerivedStatus = { status: "passed" | "failed" } | { status: "error"; kind: DerivedErrorKind }

/** The suite of the current ticket; without a ticket only the scaffold is checked. */
export const SCAFFOLD_SUITE = "scaffold"

/**
 * The platform does not trust the `status` field of a report. Rules (docs/contracts/grade-report.md):
 * an `error` from the reference is taken as is; any failed criterion (any suite) -> failed; no passed criterion in the
 * suite of the current ticket (all skipped or none) -> error/no_tests; otherwise passed.
 */
export function deriveStatus(report: GradeReportLike): DerivedStatus {
  if (report.error) return { status: "error", kind: report.error.kind }
  if (report.criteria.some((c) => c.status === "failed")) return { status: "failed" }
  const suite = report.ticket ?? SCAFFOLD_SUITE
  if (!report.criteria.some((c) => c.suite === suite && c.status === "passed")) return { status: "error", kind: "no_tests" }
  return { status: "passed" }
}
