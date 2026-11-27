import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const dir = join(process.cwd(), "supabase/migrations")
const file = "20261201120000_rl11_memories.sql"
const sql = readFileSync(join(dir, file), "utf8")
const fn = sql.slice(sql.indexOf("create function public.upsert_memory"))

describe("rl11 memories migration", () => {
  it("sorts after the migrations it builds on (the last one before it is 20261130120000)", () => {
    const before = readdirSync(dir).filter((f) => f < file)
    expect(before[before.length - 1] ?? "").toBe("20261130120000_rl09_review_screen.sql")
  })
  it("adds kind, topic, updated_at and a ticket run that is kept (set null) when the run is deleted", () => {
    expect(sql).toMatch(/memories add column kind text/)
    expect(sql).toMatch(/memories add column topic text/)
    expect(sql).toMatch(/add column ticket_run_id uuid references public\.ticket_runs\(id\) on delete set null/)
    expect(sql).toMatch(/memories add column updated_at timestamptz not null default now\(\)/)
    expect(sql).toMatch(/check \(kind in \('strength', 'work_on'\)\)/)
  })
  it("has a unique key per user, persona and topic WITHOUT a condition on deleted_at", () => {
    const m = sql.match(/create unique index memories_user_persona_topic_key on public\.memories \(user_id, persona_id, topic\)([^;]*);/)
    expect(m).not.toBeNull()
    expect(m![1].trim()).toBe("")
  })
  it("gives the user no write rights on memories (service_role only)", () => {
    expect(sql).not.toMatch(/grant [^;]*on table public\.memories to authenticated/i)
    expect(sql).not.toMatch(/create policy[^;]*on public\.memories/i)
    expect(sql).toMatch(/grant select, insert, update, delete on table public\.memories to service_role/)
  })
  it("the function is security invoker with an empty search_path and service_role only", () => {
    expect(fn).toMatch(/security invoker\s+set search_path = ''/)
    expect(sql).toMatch(/revoke all on function public\.upsert_memory\(uuid, uuid, text, text, text, text, uuid, uuid\) from public, anon, authenticated/)
    expect(sql).toMatch(/grant execute on function public\.upsert_memory\(uuid, uuid, text, text, text, text, uuid, uuid\) to service_role/)
  })
  it("checks the owner of the ticket run and the sprint run, and locks per user and persona", () => {
    expect(fn).toMatch(/t\.id = p_ticket_run_id and t\.user_id = p_user_id/)
    expect(fn).toMatch(/s\.id = p_sprint_run_id and s\.user_id = p_user_id/)
    expect(fn).toMatch(/pg_advisory_xact_lock\(hashtextextended\([^)]*p_user_id[^)]*p_persona_id/)
  })
  it("is one upsert that touches an active row only, and a deleted one writes nothing", () => {
    expect(fn).toMatch(/on conflict \(user_id, persona_id, topic\) do update[\s\S]*?where m\.deleted_at is null/)
    expect(fn).toMatch(/if v_id is null then\s+return 'deleted'/)
  })
  it("evicts beyond 8 by updated_at for good, and writes the event only on insert", () => {
    expect(fn).toMatch(/delete from public\.memories[\s\S]*?order by o\.updated_at desc[\s\S]*?offset 7/)
    expect(fn.indexOf("return 'updated'")).toBeLessThan(fn.indexOf("insert into public.activity"))
  })
  it("the feed event has no text, a dedupe key per note, a sprint run and the link to the note", () => {
    expect(fn).toMatch(/'memory_noted'/)
    expect(fn).toMatch(/jsonb_build_object\('persona', v_persona, 'topic', p_topic, 'kind', p_kind\)/)
    expect(fn).not.toMatch(/jsonb_build_object\([^)]*p_note/)
    expect(fn).toMatch(/'memory_noted:' \|\| v_id::text/)
    expect(sql).toMatch(/activity add column memory_id uuid references public\.memories\(id\) on delete cascade/)
    expect(sql).toMatch(/'review_approved', 'memory_noted'/)
  })
  it("hides the events of deleted notes from the browser read too", () => {
    expect(sql).toMatch(/create policy "activity_select_own"[\s\S]*?memory_id is null or exists \(select 1 from public\.memories m where m\.id = memory_id\)/)
  })
})
