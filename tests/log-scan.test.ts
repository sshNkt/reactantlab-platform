import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * RL-41: a console call in the platform code never interpolates a repository name or a student's data, and never prints a bare error
 * (its message can hold a URL, a path with a login, a driver text). This scanner is a safety net, not a guarantee: it reads the text of
 * direct `console.*` calls only, so a call through a wrapper (`deps.log.error(...)`) or a value built elsewhere is invisible to it.
 */
const ROOT = process.cwd()
const SKIP = [join("lib", "reviews", "eval")]
const NAMES = "repo|repoName|repo_name|login|githubLogin|github_login|userLogin|github_id|githubId|email|full_name|fullName|owner|baseRef|headRef"
const FORBIDDEN = new RegExp(`\\b(${NAMES})\\b`)
/** A bare error value or its text: `e`, `err`, `error`, `cause`, `fooError`, `x.message`, `x.stack`. Wrapped in codeText/errorLine/safeDetail it is a call, not bare. */
const BARE_ERROR = /^(?:e|err|error|cause|exception|\w*Error)$|\.(?:message|stack)$/

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = join(dir, e.name)
    if (e.isDirectory()) return SKIP.includes(rel) || e.name === "node_modules" ? [] : files(rel)
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : []
  })
}

/** The text of every `console.<m>(...)` call (balanced parentheses). */
function consoleCalls(source: string): string[] {
  const calls: string[] = []
  const re = /console\.(?:log|info|warn|error|debug)\(/g
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 1
    let i = re.lastIndex
    while (i < source.length && depth > 0) {
      if (source[i] === "(") depth++
      else if (source[i] === ")") depth--
      i++
    }
    calls.push(source.slice(m.index, i))
  }
  return calls
}

/** Splits the text of a call at top-level commas (strings and template literals are replaced first so their commas do not count). */
function topLevelArgs(call: string): string[] {
  const open = call.indexOf("(")
  const inner = call.slice(open + 1, call.lastIndexOf(")"))
  const args: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of inner) {
    if ("([{".includes(ch)) depth++
    if (")]}".includes(ch)) depth--
    if (ch === "," && depth === 0) {
      args.push(cur.trim())
      cur = ""
    } else cur += ch
  }
  if (cur.trim() !== "") args.push(cur.trim())
  return args
}

/** What is wrong with a console call, if anything: forbidden names or bare errors in `${...}` and in arguments after the message. */
function risky(call: string): string[] {
  const hits: string[] = []
  for (const part of call.matchAll(/\$\{([^}]*)\}/g)) {
    if (FORBIDDEN.test(part[1])) hits.push(part[0])
    if (BARE_ERROR.test(part[1].trim())) hits.push(part[0])
  }
  const stripped = call.replace(/`[^`]*`|"[^"]*"|'[^']*'/g, '""')
  for (const arg of topLevelArgs(stripped)) {
    if (arg === '""') continue
    if (FORBIDDEN.test(arg)) hits.push(arg)
    if (BARE_ERROR.test(arg)) hits.push(arg)
  }
  return hits
}

describe("console calls in lib and app", () => {
  const sources = [...files("lib"), ...files("app")].map((f) => ({ f, text: readFileSync(join(ROOT, f), "utf8") }))

  it("finds the console calls it scans", () => {
    expect(sources.flatMap((s) => consoleCalls(s.text)).length).toBeGreaterThan(50)
  })

  it("never interpolate a repository name, login, github_id, email or full name", () => {
    const bad = sources.flatMap((s) => consoleCalls(s.text).filter((c) => risky(c).length > 0).map((c) => `${s.f}: ${c.split("\n")[0]}`))
    expect(bad).toEqual([])
  })

  it("the scanner recognizes a violation", () => {
    expect(risky("console.error(`x ${run.repo}`)")).not.toEqual([])
    expect(risky("console.error('x', user.github_login)")).not.toEqual([])
    expect(risky("console.error(`x ${repoName}`)")).not.toEqual([])
    expect(risky("console.error(`x ${pr.fullName}`)")).not.toEqual([])
    expect(risky("console.error('x', githubLogin)")).not.toEqual([])
    expect(risky("console.error(`x ${owner}`)")).not.toEqual([])
    expect(risky("console.error(`x ${pr.baseRef}`)")).not.toEqual([])
    expect(risky("console.error(`x ${pr.headRef}`)")).not.toEqual([])
    expect(risky("console.error(`x ${repo.full_name}`)")).not.toEqual([])
    expect(risky("console.error('x', error)")).not.toEqual([])
    expect(risky("console.error('x', e)")).not.toEqual([])
    expect(risky("console.error('x', err.message)")).not.toEqual([])
    expect(risky("console.error(`x ${error}`)")).not.toEqual([])
    expect(risky("console.error(`x ${e.message}`)")).not.toEqual([])
    expect(risky("console.error(`x ${dbError}`)")).not.toEqual([])
  })

  it("the scanner accepts safe calls", () => {
    expect(risky('console.error("repository name is bad")')).toEqual([])
    expect(risky("console.error(`x ${codeText(error)}`)")).toEqual([])
    expect(risky("console.error(`${errorLine('where', e)} ${safeDetail(e)}`)")).toEqual([])
    expect(risky("console.error('x', codeText(e))")).toEqual([])
    expect(risky("console.info(`pr #${pr.number} of ${ticket.code}`)")).toEqual([])
  })
})
