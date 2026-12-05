import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/** RL-41: a console call in the platform code never interpolates a repository name or a student's data. */
const ROOT = process.cwd()
const SKIP = [join("lib", "reviews", "eval")]
const FORBIDDEN = /\b(repo|login|github_id|email|full_name|github_login)\b/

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

/** Only the interpolated parts `${...}` and bare identifiers after the first string argument matter; plain words in text do not. */
function risky(call: string): string[] {
  const hits: string[] = []
  for (const part of call.matchAll(/\$\{([^}]*)\}/g)) if (FORBIDDEN.test(part[1])) hits.push(part[0])
  const rest = call.replace(/`[^`]*`|"[^"]*"|'[^']*'/g, (s) => (s.startsWith("`") ? "" : '""'))
  if (/,\s*[\w.?]*\b(repo|login|github_id|email|full_name|github_login)\b/.test(rest) || /\+\s*[\w.]*\b(repo|login|github_id|email|full_name)\b/.test(rest)) hits.push("argument")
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
    expect(risky('console.error("repository name is bad")')).toEqual([])
  })
})
