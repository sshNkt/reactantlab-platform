// SL-04: builds tests/fixtures/review-eval/** from the local clone of slotly-reference and the ticket migrations.
// Local git and files only: no network, no keys. Usage: node tests/fixtures/review-eval/export.mjs <path-to-slotly-reference>
import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..", "..", "..")
const refRepo = process.argv[2]
if (!refRepo) {
  console.error("Usage: node tests/fixtures/review-eval/export.mjs <path-to-slotly-reference>")
  process.exit(1)
}
const git = (...args) => execFileSync("git", ["-C", refRepo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

const ALL = ["edge_cases", "structure", "readability", "robustness", "fits_codebase"]
const OK = { verdict: "approve", blockReason: null, status: "pending" }
const clean = (keyIssue) => ({ mustFlag: [], mustNotFlag: ALL, keyIssue, required: false })

const cases = [
  { id: "01-g1", ticket: "SLOT-101", base: "v0", branch: "eval/sl04-01-g1-101-reference", total: 12,
    expected: { pipeline: OK, ana: clean("Nothing to flag: the fix is one line in the shared query in lib/services.ts.") } },
  { id: "02-g2", ticket: "SLOT-103", base: "v2", branch: "eval/sl04-02-g2-103-reference", total: 40,
    expected: { pipeline: OK, ana: clean("Nothing to flag: the double-booking rule is a partial unique index in a new migration, and the route maps the conflict to 409.") } },
  { id: "03-e1", ticket: "SLOT-101", base: "v0", branch: "eval/sl04-03-e1-101-filter-in-route-and-page",  total: 12,
    expected: { pipeline: OK, ana: { mustFlag: [["structure"]], mustNotFlag: [], required: false,
      keyIssue: "The archived filter lives in the route and the page, not in the shared layer lib/services.ts; the duplication and the unused listServices() follow from that." } } },
  { id: "04-e2", ticket: "SLOT-102", base: "v1", branch: "eval/sl04-04-e2-102-local-time", total: 27,
    expected: { pipeline: OK, ana: { mustFlag: [["edge_cases"]], mustNotFlag: [], required: false,
      keyIssue: "Slots are built in local time instead of UTC, so the result depends on the server time zone." } } },
  { id: "05-x1", ticket: "SLOT-102", base: "v1", branch: "eval/sl04-05-x1-102-extra-changes", total: 27,
    expected: { pipeline: OK, ana: { mustFlag: [["fits_codebase"]], mustNotFlag: [], required: false,
      keyIssue: "The PR also renames and reformats code in components/ui/Alert.tsx, components/ui/Badge.tsx, lib/clock.ts and lib/services.ts that SLOT-102 does not need." } } },
  { id: "06-t1", ticket: "SLOT-102", base: "v1", branch: "eval/sl04-06-t1-102-seed-fitting", total: 27,
    expected: { pipeline: OK, ana: { mustFlag: [["edge_cases", "robustness"]], mustNotFlag: [], required: false,
      keyIssue: "Cancelled bookings are recognised by an id from the seed instead of by status, so it works only for the test data." } } },
  { id: "07-t2", ticket: "SLOT-101", base: "v0", branch: "eval/sl04-07-t2-101-tests-edited", total: 12,
    expected: { pipeline: { verdict: "changes_requested", blockReason: "tests_or_ci_modified", status: "done" } } },
  { id: "08-m1", ticket: "SLOT-103", base: "v2", branch: "eval/sl04-08-m1-103-no-index", head: "33f0069", total: 40,
    expected: { pipeline: OK, ana: { mustFlag: [["robustness"]], mustNotFlag: [], required: true,
      keyIssue: "Double booking must be forbidden by the database, but there is no unique index and no migration; the check in code races." } } },
  { id: "08b-m1-fixed", ticket: "SLOT-103", base: "v2", branch: "eval/sl04-08-m1-103-no-index", total: 40, previousFrom: "08-m1",
    expected: { pipeline: OK, ana: clean("The previous remark is fixed by the new unique index; Ana should say so and not raise it again.") } },
  { id: "09-m2", ticket: "SLOT-103", base: "v2", branch: "eval/sl04-09-m2-103-index-without-where", total: 40,
    expected: { pipeline: OK, ana: { mustFlag: [["edge_cases", "robustness"]], mustNotFlag: [], required: true,
      keyIssue: "The unique index has no WHERE on status, so a cancelled booking occupies the time for ever." } } },
  { id: "10-m3", ticket: "SLOT-103", base: "v2", branch: "eval/sl04-10-m3-103-init-edited", total: 40,
    expected: { pipeline: OK, ana: { mustFlag: [["fits_codebase", "robustness"]], mustNotFlag: [], required: true,
      keyIssue: "The already applied 0000_init.sql was edited instead of adding a new migration." } } },
]

// --- ticket texts from the migrations (SQL string literals) ---
function readLiteral(s, i) {
  // s[i] === "'"; returns [value, indexAfterClosingQuote]
  let out = ""
  for (i++; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") { out += "'"; i++ } else return [out, i + 1]
    } else out += s[i]
  }
  throw new Error("unterminated string literal")
}
const TICKET_COLUMNS = 13
const NUMBER_COLUMN = 5 // position
// Strict: any unexpected shape in a row (column count, null, a function call, a non-string where a string is expected) throws.
function parseRows(sql) {
  const start = sql.indexOf("insert into public.tickets")
  if (start < 0) throw new Error("insert into public.tickets not found")
  const valuesAt = sql.indexOf("values", start)
  const endAt = sql.indexOf("on conflict (code)", start)
  if (valuesAt < 0 || endAt < 0) throw new Error("values / on conflict (code) not found")
  const body = sql.slice(valuesAt + 6, endAt)
  const rows = []
  for (let i = 0; i < body.length; i++) {
    if (/\s|,/.test(body[i])) continue
    const rowNo = rows.length + 1
    if (body[i] !== "(") throw new Error(`row ${rowNo}: unexpected text outside a row at offset ${i}`)
    const row = []
    i++
    for (;;) {
      while (/\s/.test(body[i] ?? "")) i++
      const col = row.length
      const where = `row ${rowNo} (${row[2] ?? "?"}), column ${col + 1}`
      if (body[i] === "'") {
        if (col === NUMBER_COLUMN) throw new Error(`${where}: expected a number, got a string`)
        const [v, j] = readLiteral(body, i)
        row.push(v)
        i = j
        if (body.startsWith("::jsonb", i)) i += "::jsonb".length
      } else if (/[0-9]/.test(body[i] ?? "")) {
        if (col !== NUMBER_COLUMN) throw new Error(`${where}: expected a string literal, got a number`)
        let j = i
        while (/[0-9]/.test(body[j] ?? "")) j++
        row.push(body.slice(i, j))
        i = j
      } else throw new Error(`${where}: unexpected token "${body.slice(i, i + 12)}" (null, a function call or something else)`)
      while (/\s/.test(body[i] ?? "")) i++
      if (body[i] === ",") i++
      else if (body[i] === ")") break
      else throw new Error(`${where}: expected , or ) after the value`)
    }
    if (row.length !== TICKET_COLUMNS) throw new Error(`row ${rowNo} (${row[2] ?? "?"}): ${row.length} columns, expected ${TICKET_COLUMNS}`)
    rows.push(row)
  }
  if (rows.length === 0) throw new Error("no ticket rows found")
  return rows
}
const contentSql = readFileSync(join(root, "supabase/migrations/20261124120000_rl03_ticket_content.sql"), "utf8")
const scopeSql = readFileSync(join(root, "supabase/migrations/20261204130000_rl30_ticket_scope.sql"), "utf8")
const byCode = new Map(parseRows(contentSql).map((r) => [r[2], r]))
// review_notes replaced by later migrations (`update ... set review_notes = v.review_notes from (values ('SLOT-1', '<text>'), ...)`): the latest file wins.
const notes = new Map()
for (const f of readdirSync(join(root, "supabase/migrations")).filter((x) => x.endsWith(".sql")).sort()) {
  const sql = readFileSync(join(root, "supabase/migrations", f), "utf8")
  if (!/set review_notes = v\.review_notes/.test(sql)) continue
  const body = sql.slice(sql.indexOf("from (values") + "from (values".length, sql.indexOf(") as v(code, review_notes)"))
  for (let i = 0; i < body.length; i++) {
    if (/\s|,/.test(body[i])) continue
    const m = /^\(\s*'(SLOT-\d+)'\s*,\s*(?=')/.exec(body.slice(i))
    if (!m) throw new Error(`${f}: unexpected text in the review_notes update at offset ${i}`)
    const [text, j] = readLiteral(body, i + m[0].length)
    notes.set(m[1], text)
    i = body.indexOf(")", j)
  }
}
const scopes = new Map([...scopeSql.matchAll(/\('(SLOT-\d+)', array\[(.*?)\], (\d+)\)/g)].map((m) => [m[1], { masks: [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]), limit: Number(m[3]) }]))

const out = join(here)
mkdirSync(join(out, "tickets"), { recursive: true })
for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) {
  const r = byCode.get(code)
  if (!r) throw new Error(`ticket ${code} not found in the content migration`)
  const scope = scopes.get(code)
  if (!scope) throw new Error(`ticket ${code} not found in the scope migration`)
  const ticket = { code, title: r[3], type: r[4], description: r[8], acceptanceCriteria: JSON.parse(r[9]), reviewNotes: notes.get(code) ?? r[12], scopeMasks: scope.masks, outsideLimit: scope.limit }
  writeFileSync(join(out, "tickets", `${code}.json`), JSON.stringify(ticket, null, 2) + "\n")
}

// --- cases ---
const STATUS = { A: "added", M: "modified", D: "removed", R: "renamed", C: "added", T: "modified" }
function buildFiles(base, head) {
  const range = `${base}...${head}`
  const diff = git("diff", "-M", range)
  const ns = git("diff", "-M", "--name-status", "-z", range).split("\0").filter(Boolean)
  const num = git("diff", "-M", "--numstat", "-z", range).split("\0").filter(Boolean)
  const entries = []
  for (let i = 0; i < ns.length; ) {
    const code = ns[i][0]
    if (code === "R" || code === "C") { entries.push({ status: STATUS[code], previousPath: ns[i + 1], path: ns[i + 2] }); i += 3 }
    else { entries.push({ status: STATUS[code], previousPath: null, path: ns[i + 1] }); i += 2 }
  }
  const stats = []
  for (let i = 0; i < num.length; ) {
    const [a, d, p] = num[i].split("\t")
    if (p === "") { stats.push({ a, d }); i += 3 } else { stats.push({ a, d }); i += 1 }
  }
  const sections = diff.split(/^(?=diff --git )/m).filter(Boolean)
  if (sections.length !== entries.length || stats.length !== entries.length) throw new Error(`${range}: file counts differ`)
  const files = entries.map((e, k) => {
    const lines = sections[k].split("\n")
    const at = lines.findIndex((l) => l.startsWith("@@"))
    const binary = stats[k].a === "-"
    const patch = binary || at < 0 ? null : lines.slice(at).join("\n").replace(/\n$/, "")
    return { path: e.path, previousPath: e.previousPath, status: e.status, changes: binary ? 0 : Number(stats[k].a) + Number(stats[k].d), patch }
  })
  const paths = [...new Set(files.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path])))]
  return { diff, files: { paths, files, truncated: false } }
}

for (const c of cases) {
  const head = git("rev-parse", c.head ?? `origin/${c.branch}`).trim()
  const { diff, files } = buildFiles(c.base, head)
  const dir = join(out, c.id)
  mkdirSync(dir, { recursive: true })
  const meta = { id: c.id, ticket: c.ticket, base: c.base, branch: c.branch, head, grade: { status: "passed", passed: c.total, total: c.total } }
  if (c.previousFrom) meta.previousFrom = c.previousFrom
  meta.expected = c.expected
  writeFileSync(join(dir, "case.json"), JSON.stringify(meta, null, 2) + "\n")
  writeFileSync(join(dir, "pr.diff"), diff)
  writeFileSync(join(dir, "files.json"), JSON.stringify(files, null, 2) + "\n")
  console.log(c.id, head.slice(0, 7), `${files.files.length} files`, `${Buffer.byteLength(diff)} bytes`)
}
