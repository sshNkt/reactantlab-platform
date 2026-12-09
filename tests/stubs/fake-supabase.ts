/**
 * RL-39: an in-memory Supabase (PostgREST) client that REALLY filters rows, so that a test with two students in the same tables
 * can show whether a query is scoped to its user. It is a model of the PostgREST semantics the app uses, not a copy of Postgres:
 *  - `eq(col, null | undefined)` throws (PostgREST would compare with the text "null"): the app must use `is`.
 *  - `neq` / `eq` / `in` / `lt` / `gt` never match a null column (SQL three-valued logic); `in(col, [])` matches nothing.
 *  - `or("a.is.null,b.neq.x")` is ONE more condition, ANDed with the other filters of the query.
 *  - A filter on an embedded table (`tickets.code`) drops the parent row only when the embed is `!inner`; without it the parent stays
 *    and the embed becomes null.
 *  - `maybeSingle` with more than one row is an error (PGRST116); `single` with none or many too.
 *  - `select(cols, { count, head: true })` returns only the count.
 *  - An operator or a method the fake does not know THROWS, so a new query shape in the app cannot pass silently.
 *  - `rpc` is NOT modelled: a handler must be given by the test; what a SQL function does is proved only by supabase/tests/*.sql.
 *
 * JOURNAL: every operation records the rows that matched its filters BEFORE `limit` / `single`, so a test can see that a query touched
 * another user's row even when `limit(1)` / `maybeSingle` hides it in the result.
 * CANARY mode: the fake ignores the filters by user (`eq("user_id", ...)`, `eq("id", ...)` on `users`). A test of isolation must turn red
 * in this mode; otherwise it proves nothing.
 */
export type Row = Record<string, unknown>
export type Tables = Record<string, Row[]>
export type Op = "select" | "insert" | "upsert" | "update" | "delete"
export type JournalEntry = { table: string; op: Op; matched: Row[] }
export type RpcHandler = (args: Record<string, unknown>) => unknown
type Relation = { table: string; fk: string }
type Result = { data: unknown; error: { code: string; message: string } | null; count?: number | null }

/** Parent table -> embed name -> the table it points to and the column of the parent that holds its id (all embeds of the app are many-to-one). */
const RELATIONS: Record<string, Record<string, Relation>> = {
  ticket_runs: { tickets: { table: "tickets", fk: "ticket_id" }, sprint_runs: { table: "sprint_runs", fk: "sprint_run_id" }, users: { table: "users", fk: "user_id" } },
  sprint_runs: { sprints: { table: "sprints", fk: "sprint_id" }, users: { table: "users", fk: "user_id" } },
  sprints: { projects: { table: "projects", fk: "project_id" } },
  tickets: { sprints: { table: "sprints", fk: "sprint_id" } },
  standups: { ticket_runs: { table: "ticket_runs", fk: "ticket_run_id" } },
  memories: { personas: { table: "personas", fk: "persona_id" }, ticket_runs: { table: "ticket_runs", fk: "ticket_run_id" } },
  activity: { memories: { table: "memories", fk: "memory_id" } },
  reviews: { users: { table: "users", fk: "user_id" } },
}

/** Unique keys that matter for `upsert(..., { onConflict })` and for a unique violation on insert (23505). */
const UNIQUE: Record<string, string[][]> = {
  activity: [["user_id", "dedupe_key"]],
  chat_messages: [["ticket_run_id", "dedupe_key"]],
  standups: [["ticket_run_id"]],
  retro_feedback: [["sprint_run_id"]],
  ticket_runs: [["sprint_run_id", "ticket_id"]],
  ticket_blocks: [["ticket_run_id", "head_sha", "reason"]],
  reviews: [["ticket_run_id", "head_sha"]],
}

/** Columns a new row gets from the database when the insert does not name them (null, not "missing"): only what the tests depend on. */
const DEFAULTS: Record<string, Row> = {
  sprint_runs: { repo_id: null, invited_at: null, invite_checked_at: null, completed_at: null, reconciled_at: null },
}

export const USER_TABLES = ["users", "sprint_runs", "ticket_runs", "reviews", "standups", "chat_messages", "memories", "activity", "ticket_blocks", "retro_feedback", "ai_calls"] as const
/** The column that names the owner of a row of a student table. */
export const ownerOf = (table: string, row: Row): unknown => (table === "users" ? row.id : row.user_id)

type Filter = { test: (row: Row, ctx: Ctx) => boolean; col: string; userFilter: boolean }
type Ctx = { fake: FakeSupabase; table: string }

const isNull = (v: unknown) => v === null || v === undefined
/** Numbers compare as numbers (10 > 9), everything else (uuids, ISO timestamps, text) as strings, the way Postgres orders them for these column types. */
const cmp = (a: unknown, b: unknown): number => {
  // a number column against a filter value that came as text (the `or()` string): the column decides
  const num = (v: unknown): number | null => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null)
  if (typeof a === "number" || typeof b === "number") {
    const x = num(a)
    const y = num(b)
    if (x !== null && y !== null) return x < y ? -1 : x > y ? 1 : 0
  }
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}
const unquote = (v: string): string => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(["\\])/g, "$1") : v)

/** Splits `a,b.in.(1,2),c` at the commas outside parentheses and quotes. */
function splitTop(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let quoted = false
  let cur = ""
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted && ch === "\\") {
      cur += ch + (text[++i] ?? "")
      continue
    }
    if (ch === '"') quoted = !quoted
    if (!quoted && ch === "(") depth++
    if (!quoted && ch === ")") depth--
    if (!quoted && depth === 0 && ch === ",") {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  if (cur !== "") out.push(cur)
  return out
}

/** Value of a column, or of `embed.col` (the embedded row is found through RELATIONS; null when there is none). */
function valueOf(fake: FakeSupabase, table: string, row: Row, path: string): unknown {
  const dot = path.indexOf(".")
  if (dot < 0) return row[path]
  const rel = RELATIONS[table]?.[path.slice(0, dot)]
  if (!rel) throw new Error(`fake-supabase: no relation ${table} -> ${path.slice(0, dot)} (add it to RELATIONS)`)
  const target = fake.tables[rel.table]?.find((r) => r.id === row[rel.fk])
  return target ? valueOf(fake, rel.table, target, path.slice(dot + 1)) : null
}

function operator(op: string, raw: string): (v: unknown) => boolean {
  switch (op) {
    case "is":
      return (v) => (raw === "null" ? isNull(v) : raw === "true" ? v === true : v === false)
    case "eq":
      return (v) => !isNull(v) && String(v) === unquote(raw)
    case "neq":
      return (v) => !isNull(v) && String(v) !== unquote(raw)
    case "lt":
      return (v) => !isNull(v) && cmp(v, unquote(raw)) < 0
    case "gt":
      return (v) => !isNull(v) && cmp(v, unquote(raw)) > 0
    case "in": {
      const items = splitTop(raw.slice(1, -1)).map(unquote)
      return (v) => !isNull(v) && items.includes(String(v))
    }
    default:
      throw new Error(`fake-supabase: unsupported operator "${op}"`)
  }
}

/** One `col.op.value` or `col.not.op.value` item of an `or(...)` list. */
function orItem(item: string): (v: Row, fake: FakeSupabase, table: string) => boolean {
  const m = /^([A-Za-z0-9_.]+?)\.(not\.)?(is|eq|neq|lt|gt|in)\.([\s\S]*)$/.exec(item)
  if (!m) throw new Error(`fake-supabase: unsupported or() item "${item}"`)
  const test = operator(m[3], m[4])
  const negate = m[2] !== undefined
  // `not.in` / `not.is` is the SQL negation; a null column makes `not.in` true in the app's use (memory_id is null is listed first anyway).
  return (row, fake, table) => (negate ? !test(valueOf(fake, table, row, m[1])) : test(valueOf(fake, table, row, m[1])))
}

type Embed = { alias: string; name: string; inner: boolean; sub: string }

/** Splits a select list into its plain columns and its embeds (`alias:name!inner(sub)`), at the top level. */
function parseSelect(list: string): { columns: string[]; embeds: Embed[] } {
  const columns: string[] = []
  const embeds: Embed[] = []
  for (const part of splitTop(list.replace(/\s+/g, " ").trim())) {
    const item = part.trim()
    const m = /^(?:([A-Za-z0-9_]+):)?([A-Za-z0-9_]+)(!inner)?\(([\s\S]*)\)$/.exec(item)
    if (m) embeds.push({ alias: m[1] ?? m[2], name: m[2], inner: m[3] !== undefined, sub: m[4] })
    else if (item !== "") columns.push(item)
  }
  return { columns, embeds }
}

export class FakeSupabase {
  readonly tables: Tables
  readonly journal: JournalEntry[] = []
  canary = false
  /** When set, the canary switches the user filters off only in queries of these tables (RL-55: one filter of a multi-query read). */
  canaryTables: readonly string[] | null = null
  private seq = 0
  constructor(tables: Tables, private readonly rpcs: Record<string, RpcHandler> = {}) {
    this.tables = tables
  }
  /** RL-51: a test adds the handler of one more rpc (a minimal model of a SQL function; the fake itself still runs no SQL). */
  onRpc(name: string, handler: RpcHandler): void {
    this.rpcs[name] = handler
  }
  /** What the code under test gets as `db` (pass it with `as never`). */
  get client() {
    return { from: (table: string) => new Query(this, table), rpc: (name: string, args: Record<string, unknown> = {}) => this.rpc(name, args) }
  }
  snapshot(): Tables {
    return structuredClone(this.tables)
  }
  clearJournal(): void {
    this.journal.length = 0
  }
  nextId(): string {
    this.seq += 1
    return `fake${this.seq.toString().padStart(8, "0")}`
  }
  /** `rpc` is not modelled: the handler of the test answers; no handler is a loud failure. */
  private rpc(name: string, args: Record<string, unknown>): Promise<Result> {
    const handler = this.rpcs[name]
    if (!handler) throw new Error(`fake-supabase: no handler for rpc "${name}" (rpc is proved only by the SQL smoke tests)`)
    return Promise.resolve({ data: handler(args), error: null })
  }

  /** Rows of an embed for one parent row, filtered by the embed's own select (nested), as an object (many-to-one). */
  embed(table: string, row: Row, e: Embed, filters: Filter[]): Row | null {
    const rel = RELATIONS[table]?.[e.name]
    if (!rel) throw new Error(`fake-supabase: no relation ${table} -> ${e.name} (add it to RELATIONS)`)
    const target = this.tables[rel.table]?.find((r) => r.id === row[rel.fk])
    if (!target) return null
    for (const f of filters) if (f.col.startsWith(`${e.name}.`) && !f.test(row, { fake: this, table })) return null
    return this.project(rel.table, target, e.sub)
  }

  project(table: string, row: Row, list: string): Row {
    const { columns, embeds } = parseSelect(list)
    const out: Row = {}
    if (columns.length === 0 || columns.includes("*")) Object.assign(out, row)
    else for (const c of columns) out[c] = row[c]
    for (const e of embeds) out[e.alias] = this.embed(table, row, e, [])
    return out
  }
}

class Query implements PromiseLike<Result> {
  private op: Op = "select"
  private list = "*"
  private opts: { count?: string; head?: boolean } = {}
  private values: Row | Row[] | null = null
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {}
  private readonly filters: Filter[] = []
  private orderBy: { col: string; asc: boolean; nullsFirst: boolean | undefined } | null = null
  private max: number | null = null
  private mode: "many" | "maybe" | "single" = "many"
  private returning = true

  constructor(
    private readonly fake: FakeSupabase,
    private readonly table: string,
  ) {}

  select(list = "*", opts: { count?: string; head?: boolean } = {}): this {
    // After insert / update / delete / upsert `select` only asks for the changed rows back.
    if (this.op === "select") this.opts = opts
    this.list = list
    this.returning = true
    return this
  }
  insert(values: Row | Row[]): this {
    this.op = "insert"
    this.values = values
    this.returning = false
    return this
  }
  upsert(values: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}): this {
    this.op = "upsert"
    this.values = values
    this.upsertOpts = opts
    this.returning = false
    return this
  }
  update(values: Row): this {
    this.op = "update"
    this.values = values
    this.returning = false
    return this
  }
  delete(): this {
    this.op = "delete"
    this.returning = false
    return this
  }

  private add(col: string, test: (v: unknown) => boolean, userFilter = false): this {
    this.filters.push({ col, userFilter, test: (row, ctx) => test(valueOf(ctx.fake, ctx.table, row, col)) })
    return this
  }
  eq(col: string, value: unknown): this {
    if (isNull(value)) throw new Error(`fake-supabase: eq("${col}", ${String(value)}) - PostgREST would compare with the text "null"; use is(col, null)`)
    return this.add(col, (v) => !isNull(v) && String(v) === String(value), col === "user_id" || (this.table === "users" && col === "id"))
  }
  neq(col: string, value: unknown): this {
    if (isNull(value)) throw new Error(`fake-supabase: neq("${col}", ${String(value)}) is not supported`)
    return this.add(col, (v) => !isNull(v) && String(v) !== String(value))
  }
  is(col: string, value: null | boolean): this {
    return this.add(col, operator("is", String(value)))
  }
  not(col: string, op: string, value: unknown): this {
    // `in` as supabase-js documents it takes the text "(a,b)" (https://supabase.com/docs/reference/javascript/not); a list is accepted too.
    const raw = op === "in" && Array.isArray(value) ? `(${value.join(",")})` : String(value)
    const test = operator(op, raw)
    return this.add(col, (v) => !test(v))
  }
  in(col: string, values: readonly unknown[]): this {
    const set = values.map(String)
    return this.add(col, (v) => !isNull(v) && set.includes(String(v)))
  }
  lt(col: string, value: unknown): this {
    return this.add(col, (v) => !isNull(v) && cmp(v, value) < 0)
  }
  gt(col: string, value: unknown): this {
    return this.add(col, (v) => !isNull(v) && cmp(v, value) > 0)
  }
  or(text: string): this {
    const items = splitTop(text).map(orItem)
    this.filters.push({ col: "(or)", userFilter: false, test: (row, ctx) => items.some((t) => t(row, ctx.fake, ctx.table)) })
    return this
  }
  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    this.orderBy = { col, asc: opts.ascending !== false, nullsFirst: opts.nullsFirst }
    return this
  }
  limit(n: number): this {
    this.max = n
    return this
  }
  maybeSingle(): this {
    this.mode = "maybe"
    return this
  }
  single(): this {
    this.mode = "single"
    return this
  }

  then<R1 = Result, R2 = never>(ok?: ((v: Result) => R1 | PromiseLike<R1>) | null, bad?: ((e: unknown) => R2 | PromiseLike<R2>) | null): PromiseLike<R1 | R2> {
    return Promise.resolve().then(() => this.run()).then(ok, bad)
  }

  private err(code: string, message: string): Result {
    return { data: null, error: { code, message }, count: null }
  }

  private matching(rows: Row[]): Row[] {
    const ctx: Ctx = { fake: this.fake, table: this.table }
    const embeds = parseSelect(this.list).embeds
    const inner = embeds.filter((e) => e.inner).map((e) => e.name)
    return rows.filter((row) =>
      this.filters.every((f) => {
        if (this.fake.canary && f.userFilter && (this.fake.canaryTables === null || this.fake.canaryTables.includes(this.table))) return true
        const dot = f.col.indexOf(".")
        // A filter on an embed that is not `!inner` does not drop the parent (PostgREST): it only empties the embed.
        if (dot > 0 && !inner.includes(f.col.slice(0, dot))) return true
        return f.test(row, ctx)
      }),
    )
  }

  private shape(rows: Row[]): Row[] {
    const embeds = parseSelect(this.list).embeds
    return rows.map((r) => {
      const out = this.fake.project(this.table, r, this.list)
      for (const e of embeds) if (!e.inner) out[e.alias] = this.fake.embed(this.table, r, e, this.filters)
      return out
    })
  }

  private run(): Result {
    const rows = (this.fake.tables[this.table] ??= [])
    if (this.op === "select") return this.read(rows)
    if (this.op === "insert" || this.op === "upsert") return this.write(rows)
    const hit = this.matching(rows)
    this.fake.journal.push({ table: this.table, op: this.op, matched: structuredClone(hit) })
    if (this.op === "update") for (const r of hit) Object.assign(r, this.values as Row)
    else for (const r of hit) rows.splice(rows.indexOf(r), 1)
    return this.answer(this.shape(structuredClone(hit)))
  }

  private read(rows: Row[]): Result {
    let hit = this.matching(rows)
    this.fake.journal.push({ table: this.table, op: "select", matched: structuredClone(hit) })
    if (this.opts.count && this.opts.head) return { data: null, error: null, count: hit.length }
    // Parents dropped by an inner embed whose row is missing.
    const inner = parseSelect(this.list).embeds.filter((e) => e.inner)
    hit = hit.filter((r) => inner.every((e) => this.fake.embed(this.table, r, e, this.filters) !== null))
    if (this.orderBy) {
      const { col, asc, nullsFirst } = this.orderBy
      const nullsAtStart = nullsFirst ?? !asc
      hit = [...hit].sort((a, b) => {
        const x = a[col]
        const y = b[col]
        if (isNull(x) || isNull(y)) return isNull(x) && isNull(y) ? 0 : isNull(x) === nullsAtStart ? -1 : 1
        return asc ? cmp(x, y) : cmp(y, x)
      })
    }
    const cut = this.max === null ? hit : hit.slice(0, this.max)
    return { ...this.answer(this.shape(cut)), count: this.opts.count ? hit.length : null }
  }

  private write(rows: Row[]): Result {
    const incoming = (Array.isArray(this.values) ? this.values : [this.values as Row]).map((r) => structuredClone(r))
    const keys = this.op === "upsert" && this.upsertOpts.onConflict ? [this.upsertOpts.onConflict.split(",")] : (UNIQUE[this.table] ?? [])
    const written: Row[] = []
    for (const row of incoming) {
      const clash = rows.find((r) => keys.some((k) => k.every((c) => !isNull(row[c]) && r[c] === row[c])))
      if (clash) {
        if (this.op === "insert") return this.err("23505", `duplicate key on ${this.table}`)
        if (this.upsertOpts.ignoreDuplicates) continue
        Object.assign(clash, row)
        written.push(clash)
        continue
      }
      const stored: Row = { id: this.fake.nextId(), ...DEFAULTS[this.table], ...row }
      rows.push(stored)
      written.push(stored)
    }
    this.fake.journal.push({ table: this.table, op: this.op, matched: structuredClone(written) })
    return this.answer(this.shape(structuredClone(written)))
  }

  /** The body of the answer: `data` of a mutation is null unless `select()` came after it; maybeSingle / single rules. */
  private answer(rows: Row[]): Result {
    if (this.op !== "select" && !this.returning) return { data: null, error: null }
    if (this.mode === "many") return { data: rows, error: null }
    if (rows.length > 1) return this.err("PGRST116", "JSON object requested, multiple (or no) rows returned")
    if (rows.length === 0) return this.mode === "maybe" ? { data: null, error: null } : this.err("PGRST116", "JSON object requested, multiple (or no) rows returned")
    return { data: rows[0], error: null }
  }
}
