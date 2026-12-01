import type { PullFile } from "./github"

/**
 * RL-30: finds secrets in the ADDED lines of the final diff of a PR (the `patch` of each file of "List pull request files",
 * https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files), and by the NAME of a file (.env*, *.pem, *.key).
 *
 * Rule of this module: a found secret goes nowhere. The result holds only the path of the file and the name of the rule that fired,
 * never the matched text, a fragment, a line or a line number. Do not log the lines, do not put them in an error.
 */
export type SecretRule =
  | "aws_access_key"
  | "github_token"
  | "slack_token"
  | "stripe_key"
  | "google_api_key"
  | "anthropic_key"
  | "openai_key"
  | "private_key"
  | "env_file"
  | "pem_file"
  | "key_file"

export type SecretFinding = { path: string; rule: SecretRule }

/** Known formats only, test keys included ("there are no keys in code"; no general `password=`). Anthropic is before OpenAI: `sk-ant-` also looks like `sk-`. */
const CONTENT_RULES: ReadonlyArray<{ rule: SecretRule; pattern: RegExp }> = [
  { rule: "aws_access_key", pattern: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/ },
  { rule: "github_token", pattern: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { rule: "slack_token", pattern: /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { rule: "stripe_key", pattern: /(?<![A-Za-z0-9_])[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/ },
  { rule: "google_api_key", pattern: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/ },
  { rule: "anthropic_key", pattern: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/ },
  // Real prefixes only (sk-proj-, sk-svcacct-, sk-admin-) with a long tail, and the old format: `sk-` + 48 letters/digits with no hyphen or
  // underscore (the old key is 51 characters). A plain `sk-` + a kebab-case word (`sk-learn-tutorial-...`) is not a key.
  { rule: "openai_key", pattern: /(?<![A-Za-z0-9])(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|sk-[A-Za-z0-9]{48,})/ },
  { rule: "private_key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
]

/** `.env` files that are meant to be committed. */
const ENV_TEMPLATES: readonly string[] = [".env.example", ".env.sample", ".env.template"]

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1).toLowerCase()

/** The rule by the name of the file (works without a patch); null for an ordinary name. */
export function secretRuleByName(path: string): SecretRule | null {
  const name = baseName(path)
  if (name.startsWith(".env")) return ENV_TEMPLATES.includes(name) ? null : "env_file"
  if (name.endsWith(".pem")) return "pem_file"
  if (name.endsWith(".key")) return "key_file"
  return null
}

/** The first content rule that matches one added line, or null. */
function ruleOfLine(line: string): SecretRule | null {
  for (const { rule, pattern } of CONTENT_RULES) if (pattern.test(line)) return rule
  return null
}

/** The first rule that matches an ADDED line of a patch (lines that start with "+"; hunk headers and context lines are not added lines). */
export function secretRuleInPatch(patch: string): SecretRule | null {
  for (const line of patch.split("\n")) {
    if (!line.startsWith("+")) continue
    const rule = ruleOfLine(line.slice(1))
    if (rule) return rule
  }
  return null
}

export type SecretScan = {
  findings: SecretFinding[]
  /** Files that could not be read by content (no `patch`: too large or binary); the rule by name still ran for them. */
  skipped: number
}

/**
 * One finding per file at most (the name first, then the content). A removed file is not a secret. A file with changes but without
 * `patch` is counted in `skipped` (the caller logs the event `secret_scan_skipped`, without paths); nothing is blocked for it.
 */
export function scanSecrets(files: ReadonlyArray<PullFile>): SecretScan {
  const findings: SecretFinding[] = []
  let skipped = 0
  for (const file of files) {
    if (file.status === "removed") continue
    const byName = secretRuleByName(file.path)
    if (byName) {
      findings.push({ path: file.path, rule: byName })
      continue
    }
    if (file.patch === null) {
      if (file.changes > 0) skipped += 1
      continue
    }
    const byContent = secretRuleInPatch(file.patch)
    if (byContent) findings.push({ path: file.path, rule: byContent })
  }
  return { findings, skipped }
}
