// SL-04 / RL-47: strict reader of tickets.review_notes from SQL migrations. Shared by export.mjs and tests/review-eval-fixtures.test.ts.
// Criterion: any statement that mentions review_notes (comments and string literals do not count) must be DDL (create table, alter table ... add column)
// or one of two known shapes (`alter table` only when it adds a column), otherwise the reader throws:
//   1. insert into public.tickets (... review_notes ...) values ... on conflict (code) do update set ... review_notes = excluded.review_notes
//      (one such insert per file; the statement is parsed by the caller's insertRows)
//   2. update public.tickets [as x] set review_notes = v.review_notes from (values ('SLOT-1', '<text>'), ...) as v(code, review_notes) where x.code = v.code
// Any other form (plain set, `only`, quoted names, merge, another alias, ...) is an error, never silently skipped.
// Dollar-quoting ($$) is not supported: such statements end up as errors.

/** @param {string} s @param {number} i s[i] is the opening quote @returns {[string, number]} value and index after the closing quote */
export function readLiteral(s, i) {
  let out = ""
  for (i++; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") {
        out += "'"
        i++
      } else return [out, i + 1]
    } else out += s[i]
  }
  throw new Error("unterminated string literal")
}

/** Splits SQL into statements by `;` outside literals and comments; comments are dropped, literals are kept. @param {string} sql @returns {string[]} */
export function statements(sql) {
  const out = []
  let cur = ""
  for (let i = 0; i < sql.length; ) {
    if (sql[i] === "'") {
      const [, j] = readLiteral(sql, i)
      cur += sql.slice(i, j)
      i = j
    } else if (sql.startsWith("--", i)) {
      while (i < sql.length && sql[i] !== "\n") i++
    } else if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2)
      if (end < 0) throw new Error("unterminated block comment")
      i = end + 2
    } else if (sql[i] === ";") {
      out.push(cur)
      cur = ""
      i++
    } else cur += sql[i++]
  }
  out.push(cur)
  return out
}

/** @param {string} s @returns {string} */
function maskLiterals(s) {
  let out = ""
  for (let i = 0; i < s.length; ) {
    if (s[i] === "'") {
      const [, j] = readLiteral(s, i)
      out += "''"
      i = j
    } else out += s[i++]
  }
  return out
}

// DDL that cannot change the data: create table, or alter table that only adds a column. `alter column ... type ... using '...'` rewrites
// the data, so it is not skipped (unknown form).
const DDL = /^\s*(?:create\s+table\b|alter\s+table\b(?=[\s\S]*?\badd\s+column\b)(?![\s\S]*?\balter\s+column\b))/i
const INSERT_FORM = /^\s*insert\s+into\s+public\.tickets\s*\([^)]*\breview_notes\b[\s\S]*\bon\s+conflict\s*\(\s*code\s*\)\s+do\s+update\s+set\b[\s\S]*\breview_notes\s*=\s*excluded\.review_notes\s*$/i
const UPDATE_HEAD = /^\s*update\s+public\.tickets(?:\s+as\s+(\w+))?\s+set\s+review_notes\s*=\s*v\.review_notes\s+from\s*\(\s*values\b/i
const BLOCK_END = /^\)\s*as\s+v\s*\(\s*code\s*,\s*review_notes\s*\)/i

/** Parses the `values` rows of one update statement (after `values`) up to `) as v(code, review_notes)`. @returns {[Map<string, string>, number]} rows and the index after the block end */
function updateBlock(text, from, where) {
  const out = new Map()
  let i = from
  for (;;) {
    while (i < text.length && /[\s,]/.test(text[i])) i++
    if (i >= text.length) throw new Error(`${where}: the values block has no ") as v(code, review_notes)"`)
    const end = BLOCK_END.exec(text.slice(i))
    if (end) return [out, i + end[0].length]
    const m = /^\(\s*'(SLOT-\d+)'\s*,\s*(?=')/.exec(text.slice(i))
    if (!m) throw new Error(`${where}: unexpected text at offset ${i}`)
    const [value, j] = readLiteral(text, i + m[0].length)
    let k = j
    while (/\s/.test(text[k] ?? "")) k++
    if (text[k] !== ")") throw new Error(`${where}: ${m[1]}: expected ) after the text`)
    out.set(m[1], value)
    i = k + 1
  }
}

/**
 * All review_notes written by one migration, by ticket code. Throws on an unknown form of writing review_notes.
 * @param {string} sql
 * @param {(sql: string) => Map<string, string[]>} insertRows parser of the insert form (code -> row, review_notes is row[12])
 * @returns {Map<string, string>}
 */
export function notesFromSql(sql, insertRows) {
  const notes = new Map()
  let insertSql = null
  for (const st of statements(sql)) {
    const masked = maskLiterals(st)
    if (!/\breview_notes\b/i.test(masked) || DDL.test(masked)) continue
    const unknown = () => new Error(`review_notes: unknown form of writing: "${masked.trim().replace(/\s+/g, " ").slice(0, 80)}"`)
    if (INSERT_FORM.test(masked)) {
      if (insertSql !== null) throw new Error("review_notes: more than one insert into tickets with review_notes in one file")
      insertSql = st
      continue
    }
    const head = UPDATE_HEAD.exec(st)
    if (!head || !UPDATE_HEAD.test(masked)) throw unknown()
    const [rows, end] = updateBlock(st, head[0].length, "review_notes update")
    const alias = head[1] ?? "tickets"
    if (!new RegExp(`^\\s*where\\s+${alias}\\.code\\s*=\\s*v\\.code\\s*$`, "i").test(st.slice(end))) throw new Error(`review_notes update: expected exactly "where ${alias}.code = v.code" after the values block`)
    for (const [code, text] of rows) notes.set(code, text)
  }
  if (insertSql !== null) for (const [code, row] of insertRows(insertSql)) notes.set(code, row[12])
  return notes
}
