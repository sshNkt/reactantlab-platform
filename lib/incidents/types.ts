/**
 * RL-17: incidents = a workflow run in a student's repository that is not the grade workflow.
 * Only ids, the path (cut), the event name and times are stored: no payload, no login, no repository name (audit S3).
 */
export type IncidentKind = "foreign_workflow" | "github_run" | "modified_grade"

/** `repo` = `<org>/<repo>` from sprint_runs.repo (needed to take access away); null if the run has no name. `login` = users.github_login (for the message about a revoke). */
export type IncidentOwner = { user_id: string; github_id: number; repo: string | null; login: string | null }

export type NewIncident = {
  user_id: string
  repo_id: number
  run_id: number
  path: string
  event: string | null
  kind: IncidentKind
  /** The run is from the student's own repository AND was started by the student. */
  by_student: boolean
}

export type RecordedIncident = { created: boolean; id: string | null; suppressed: boolean }

/** What the message to the owner needs; the login and the repository name are read at the moment of sending, never stored in the incident. */
export type NotifyContext = {
  id: string
  kind: IncidentKind
  path: string | null
  event: string | null
  by_student: boolean
  run_id: number
  repo_id: number
  login: string
  /** `<org>/<repo>` from sprint_runs.repo; null if the run has no name. */
  repo: string | null
  /** `repo_incidents.revoked_at` is set: access was taken away and the repository archived. */
  revoked: boolean
  /** The owner was already told about this incident (`notified_at`). */
  notified: boolean
}

/** An incident that may take access away (the run is the student's own, from their own repository) and whether it was done. */
export const isRevokable = (c: { kind: IncidentKind; by_student: boolean }): boolean => c.by_student && c.kind !== "github_run"

export type UnsentCandidate = { id: string; repo_id: number; by_student: boolean; created_at: number }

/** What `markRevoked` changed: the incidents that got `revoked_at` now. `needsNote`: one of them (the incident of the caller excepted) was already told about ("NOT revoked yet") or is suppressed (never told), so the owner needs the short "access revoked" message. */
export type MarkedRevoked = { rows: number; needsNote: boolean }

/** An incident of a student's own run whose access is not taken away yet (`revoked_at` is null). */
export type PendingRevoke = { id: string; repo_id: number; created_at: number }

export type RecentCounts = { rows: number; messages: number }

export type IncidentStore = {
  /** The owner of the repository among ALL sprint runs (also a finished run, a student between sprints); a user whose deletion was confirmed is not returned. */
  findOwner(repoId: number): Promise<IncidentOwner | null>
  /** `repo_incident_record`: one transaction; a repeated (repo_id, run_id) inserts nothing. */
  record(incident: NewIncident): Promise<RecordedIncident>
  getNotifyContext(id: string): Promise<NotifyContext | null>
  markNotified(id: string): Promise<void>
  /**
   * The oldest `window` incidents that are neither notified nor suppressed, older than `minAgeSeconds` (the webhook has had its own try),
   * oldest first; rows of an account whose deletion was confirmed are left out. The fair choice of the few to send is `pickFairly`.
   */
  listUnsent(window: number, minAgeSeconds: number): Promise<UnsentCandidate[]>
  /**
   * What one repository (one `by_student` bucket) has had since `sinceMs`: `rows` = all rows, `messages` = rows that count against the
   * message limit (not `github_run`, not suppressed). Reads at most `cap` rows. Not atomic with `record` (see the limits in incident.ts).
   */
  countRecent(repoId: number, byStudent: boolean, sinceMs: number, cap: number): Promise<RecentCounts>
  /** Messages already SENT (`notified_at` in the window) for one repository and one `by_student` bucket, not `github_run`. Reads at most `cap` rows. */
  countNotified(repoId: number, byStudent: boolean, sinceMs: number, cap: number): Promise<number>
  /** True when any sprint run of this repository carries `access_revoked_at` (access was taken away before: nothing to do twice). */
  isRevoked(repoId: number): Promise<boolean>
  /**
   * Access of this repository was taken away: `access_revoked_at` on EVERY sprint run with this `repo_id` (the repository is shared by both
   * sprints) and `revoked_at` on its incidents of the student's own runs. Idempotent; sets only what is not set yet and says what it set now.
   * `exceptId`: the incident of the caller (it has its own message): it is marked too, but does not count for `needsNote`.
   */
  markRevoked(repoId: number, exceptId?: string | null): Promise<MarkedRevoked>
  /**
   * The oldest `window` incidents of a student's own run (not `github_run`) with `revoked_at` null AND `created_at` not before `sinceMs` (older
   * ones are left to the owner, see REVOKE_SWEEP_MAX_AGE_MS); rows of an account whose deletion was confirmed are left out.
   */
  listPendingRevokes(window: number, sinceMs: number): Promise<PendingRevoke[]>
  /** Marks an unsent incident as suppressed (over the message limit): nobody sends it. */
  suppress(id: string): Promise<void>
  /** `repo_incidents_redact_expired`: blanks the path of old rows; returns the number of rows changed. */
  redactExpired(olderThanDays: number, limit: number): Promise<number>
}

/** A failure of the notification. The text is a fixed label: the request URL holds the bot token and is never kept in an error. */
export class NotifyError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`notify failed: ${reason}`)
    this.name = "NotifyError"
    this.reason = reason
  }
}

export type Notifier = {
  /** false = the variables are not set (Preview, local, tests): nothing is sent and it is not an error. */
  configured(): boolean
  /** Sends a plain-text message; throws NotifyError. */
  send(text: string): Promise<void>
}

/** What `revokeAndArchive` (lib/account/repo-access.ts) answers, reduced to what the incident code needs. */
export type RevokeOutcome = { status: "done" } | { status: "refused"; code: string }

/** Takes access away and archives. Throws on a GitHub error (a rate limit included). `canUnarchive`: false when the time budget of the caller is gone. */
export type AccessRevoker = {
  revoke(target: { repo: string; repoId: number }, githubId: number, canUnarchive?: () => boolean): Promise<RevokeOutcome>
}

/** Reads of GitHub for the comparison of grade.yml (Contents: read). Throws on an error except a 404, which is `null`. */
export type GradeFileGithub = {
  /** Blob sha of the file at `ref` (a branch or a commit sha), `null` when the file or the ref is not found (404). */
  fileBlobSha(repoFullName: string, path: string, ref: string): Promise<string | null>
}

export type PauseLike = { isPaused(): Promise<boolean>; remember(error: unknown): Promise<void> }

export type IncidentDeps = {
  store: IncidentStore
  notifier: Notifier
  now?: () => number
  /** Takes access away. `createIncidentDeps` always makes it (it asks GitHub only when a revoke is due); absent only in tests of the rest: nothing is revoked and the message says so. */
  access?: AccessRevoker
  /** The comparison of grade.yml. Absent: no comparison. */
  github?: GradeFileGithub
  /** The pause after the GitHub rate limit: while it runs GitHub is not asked (access is not revoked, grade.yml is not compared). */
  pause?: PauseLike
  /** Pause between tries of the record, ms (default 250 x try number). Tests set 0. */
  retryDelayMs?: number
  /** The actor is the bot user of OUR App (Kai's PR): its runs are never an incident. Absent: nobody is. */
  isOurBot?(actor: { id: number | null; login: string | null }): Promise<boolean>
}
