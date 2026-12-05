// SL-04 / RL-19 p. 45: strict reader of the `insert into public.tickets` rows of a migration. Shared by tests/review-eval-fixtures.test.ts and
// tests/reviews-parse.test.ts. Any unexpected shape in a row (column count, null, a function call, a non-string where a string is expected) throws.

/** @param {string} s @param {number} i @returns {[string, number]} */
function literal(s, i) {
  let out = ""
  for (i++; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") {
        out += "'"
        i++
      } else return [out, i + 1]
    } else out += s[i]
  }
  throw new Error("unterminated literal")
}
const TICKET_COLUMNS = 13
export const NUMBER_COLUMN = 5 // position
/** @param {string} sql @returns {Map<string, string[]>} */
export function ticketRows(sql) {
  const start = sql.indexOf("insert into public.tickets")
  if (start < 0) throw new Error("insert into public.tickets not found")
  const valuesAt = sql.indexOf("values", start)
  const endAt = sql.indexOf("on conflict (code)", start)
  if (valuesAt < 0 || endAt < 0) throw new Error("values / on conflict (code) not found")
  const body = sql.slice(valuesAt + 6, endAt)
  const rows = new Map()
  let rowNo = 0
  for (let i = 0; i < body.length; i++) {
    if (/\s|,/.test(body[i])) continue
    if (body[i] !== "(") throw new Error(`row ${rowNo + 1}: unexpected text outside a row at offset ${i}`)
    rowNo++
    /** @type {string[]} */
    const row = []
    i++
    for (;;) {
      while (/\s/.test(body[i] ?? "")) i++
      const col = row.length
      const where = `row ${rowNo} (${row[2] ?? "?"}), column ${col + 1}`
      if (body[i] === "'") {
        if (col === NUMBER_COLUMN) throw new Error(`${where}: expected a number, got a string`)
        const [v, j] = literal(body, i)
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
      else throw new Error(`row ${rowNo} (${row[2] ?? "?"}), column ${col + 1}: expected , or ) after the value`)
    }
    if (row.length !== TICKET_COLUMNS) throw new Error(`row ${rowNo} (${row[2] ?? "?"}): ${row.length} columns, expected ${TICKET_COLUMNS}`)
    rows.set(row[2], row)
  }
  if (rows.size === 0) throw new Error("no ticket rows found")
  return rows
}
/** @param {Map<string, string[]>} rows @param {string} code @returns {string[]} */
export function rowOf(rows, code) {
  const row = rows.get(code)
  if (!row) throw new Error(`ticket ${code} not found in the migration`)
  return row
}

