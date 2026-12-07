import { isDeepStrictEqual } from "node:util"
import { buildWorld, type Side, type World } from "./two-users-world"
import { ownerOf, USER_TABLES, type FakeSupabase } from "./fake-supabase"

/** Where the mocked `@/lib/supabase/admin` and `@/lib/supabase/server` modules find the fake of the running case. */
export const env: { admin: FakeSupabase | null; session: FakeSupabase | null; sessionUser: string | null } = { admin: null, session: null, sessionUser: null }

/**
 * One call of the code under test, made as `side` (the "acting user"). `run` gets the client and the user id, and the whole world,
 * so a case may pass the OTHER user's ids as hostile input (the id that would arrive from the browser).
 */
export type Case = {
  name: string
  /** Build options of the world (default: both students active, A's run older). */
  world?: Parameters<typeof buildWorld>[0]
  /** Called on the fresh world before the run (e.g. clear `read_at`). */
  prep?: (w: World) => void
  run: (db: FakeSupabase["client"], user: string, w: World, side: Side) => Promise<unknown>
  /** Counters and booleans carry no marker: the exact value for each side (a function of the world when it holds ids). */
  scalar?: { a: unknown; b: unknown } | ((w: World) => { a: unknown; b: unknown })
  /** Hostile input (an id of the other user): the call must change and return nothing of the other user; there is no positive control. */
  refuses?: boolean
  /** The canary cannot make this case wrong (the answer does not depend on the user filter); the reason is the text. */
  noCanary?: string
  /** The entry reads a row of the other user by an id from the browser and refuses in the code (an id-only read): the journal of SELECTs is not held against it. */
  readsForeign?: string
  /** The case goes through an rpc: the name that must have been called with the acting user's `p_user_id` (positive control; the fake does not run SQL). */
  rpc?: string
  /** A write: the table whose rows of the acting side must change (positive control) while the rows of the other side stay as they were. */
  writes?: string
  /** RL-51: extra positive controls / expectations on the world after the run (the rows of the acting side that must have changed, and so on); returns violations. */
  check?: (w: World, side: Side) => string[]
  /** The canary switches the user filters off only in the queries of these tables (default: in all). */
  canaryTables?: readonly string[]
}

const other = (side: Side): Side => (side === "a" ? "b" : "a")

/** Everything that makes the isolation statement false for this run (empty = isolated). */
export async function violations(c: Case, side: Side, canary: boolean): Promise<string[]> {
  const w = buildWorld(c.world)
  c.prep?.(w)
  w.fake.canary = canary
  w.fake.canaryTables = c.canaryTables ?? null
  env.admin = w.fake
  env.sessionUser = side === "a" ? w.A.user : w.B.user
  const user = side === "a" ? w.A.user : w.B.user
  const foreign = other(side)
  const before = w.rowsOf(foreign)
  const own = w.rowsOf(side)
  w.fake.clearJournal()
  const out: string[] = []
  let result: unknown
  try {
    result = await c.run(w.fake.client, user, w, side)
  } catch (error) {
    out.push(`threw: ${error instanceof Error ? error.message : String(error)}`)
  }
  for (const e of w.fake.journal) {
    if (!(USER_TABLES as readonly string[]).includes(e.table)) continue
    if (c.readsForeign && e.op === "select") continue
    for (const row of e.matched) if (ownerOf(e.table, row) !== user) out.push(`journal: ${e.op} ${e.table} matched a row of the other user (${String(row.id)})`)
  }
  const text = JSON.stringify(result ?? null)
  for (const m of w.markersOf(foreign)) if (text.includes(m)) out.push(`result contains "${m}" of the other user`)
  const scalar = typeof c.scalar === "function" ? c.scalar(w) : c.scalar
  if (scalar && !isDeepStrictEqual(JSON.parse(text), JSON.parse(JSON.stringify(scalar[side] ?? null)))) out.push(`value ${text}, expected ${JSON.stringify(scalar[side])}`)
  if (!isDeepStrictEqual(w.rowsOf(foreign), before)) out.push("rows of the other user changed")
  for (const call of w.rpcCalls) if (typeof call.args.p_user_id === "string" && call.args.p_user_id !== user) out.push(`rpc ${call.name} for another user`)
  // RL-51: an rpc that takes the id of a row (a ticket run, a sprint run) must never be given an id of the other user's rows.
  const foreignIds = new Set(Object.values(w.rowsOf(foreign)).flatMap((rows) => rows.map((r) => r.id)))
  for (const call of w.rpcCalls) for (const [key, value] of Object.entries(call.args)) if (typeof value === "string" && foreignIds.has(value)) out.push(`rpc ${call.name} got an id of the other user in ${key}`)
  if (c.rpc && !w.rpcCalls.some((call) => call.name === c.rpc && call.args.p_user_id === user)) out.push(`positive control: rpc ${c.rpc} was not called for the acting user`)
  // Positive control of a write: the acting side's own rows did change.
  if (c.writes && isDeepStrictEqual(w.rowsOf(side)[c.writes], own[c.writes])) out.push(`positive control: no row of ${c.writes} changed for the acting user`)
  // Positive control of a read: the acting user's own data is in the result.
  if (!c.writes && !c.rpc && !scalar && !c.refuses && !w.markersOf(side).some((m) => text.includes(m))) out.push("positive control: no data of the acting user in the result")
  out.push(...(c.check?.(w, side) ?? []))
  return out
}

/** The kinds of violation that prove a leak (the texts `violations` writes above); `check()` lines, thrown errors and positive controls are not among them. */
const LEAK_KINDS = [/^journal: .* matched a row of the other user/, /^result contains "/, /^rows of the other user changed$/, /^rpc \S+ for another user$/, /^rpc \S+ got an id of the other user in /]

/** The violations that prove a leak (a white list): a thrown error, a missing positive control and a failed `check()` prove nothing (RL-39 audit, condition B1). */
export async function leaks(c: Case, side: Side, canary: boolean): Promise<string[]> {
  return (await violations(c, side, canary)).filter((v) => LEAK_KINDS.some((k) => k.test(v)))
}
