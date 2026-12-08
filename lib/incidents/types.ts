/**
 * RL-17: incidents = a workflow run in a student's repository that is not the grade workflow.
 * Only ids, the path (cut), the event name and times are stored: no payload, no login, no repository name (audit S3).
 */
export type IncidentKind = "foreign_workflow" | "github_run" | "modified_grade"

export type IncidentOwner = { user_id: string; github_id: number }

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
}

export type IncidentStore = {
  /** The owner of the repository among ALL sprint runs (also a finished run, a student between sprints); a user whose deletion was confirmed is not returned. */
  findOwner(repoId: number): Promise<IncidentOwner | null>
  /** `repo_incident_record`: one transaction; a repeated (repo_id, run_id) inserts nothing. */
  record(incident: NewIncident): Promise<RecordedIncident>
  getNotifyContext(id: string): Promise<NotifyContext | null>
  markNotified(id: string): Promise<void>
  /** Ids of incidents that are neither notified nor suppressed and are older than `minAgeSeconds` (the webhook has had its own try), oldest first. */
  listUnsent(limit: number, minAgeSeconds: number): Promise<string[]>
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

export type IncidentDeps = { store: IncidentStore; notifier: Notifier; now?: () => number }
