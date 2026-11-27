-- RL-11: team memory. One note per (user, persona, topic); written only by the server (service_role) from structural events, no AI.
-- The user keeps select on own non-deleted rows (init migration) and gets NO write privilege: deleting is a server action.
-- Apply before the code that writes memories is deployed (the feed kind below is refused by the old constraint).

-- Existing rows (none in production; test data only) get a unique legacy topic so that the unique index below can be built.
alter table public.memories add column kind text;
alter table public.memories add column topic text;
alter table public.memories add column ticket_run_id uuid references public.ticket_runs(id) on delete set null; -- on delete set null: the note (and its tombstone) outlives the ticket run
alter table public.memories add column updated_at timestamptz not null default now();
update public.memories set kind = 'work_on', topic = 'legacy:' || id::text where topic is null;
alter table public.memories alter column kind set not null;
alter table public.memories alter column topic set not null;
alter table public.memories add constraint memories_kind_check check (kind in ('strength', 'work_on'));
alter table public.memories add constraint memories_topic_check check (char_length(topic) between 1 and 100);
alter table public.memories add constraint memories_note_check check (char_length(note) between 1 and 1000) not valid;
alter table public.memories add constraint memories_source_check check (source ~ '^(review|block|merge|chat):.+$') not valid; -- new rows only: old test rows are not checked
create index memories_ticket_run_id_idx on public.memories(ticket_run_id);

-- No condition on deleted_at: a note the user deleted keeps its key, so the same topic never comes back (no resurrection).
create unique index memories_user_persona_topic_key on public.memories (user_id, persona_id, topic);
-- Active notes of a persona by recency (eviction over 8, prompt, screen).
create index memories_active_idx on public.memories (user_id, persona_id, updated_at desc) where deleted_at is null;

grant select, insert, update, delete on table public.memories to service_role;

-- Feed: "<Persona> noted: <note>". params: persona, topic, kind (no text); the text is read from the note at display time.
-- memory_id links the event to its note: the feed hides the events of deleted notes; a note removed by eviction takes its event along.
alter table public.activity add column memory_id uuid references public.memories(id) on delete cascade;
create index activity_memory_id_idx on public.activity(memory_id) where memory_id is not null;

-- The list is the one of 20261130120000_rl09_review_screen.sql plus the new kind; no other change.
alter table public.activity drop constraint activity_kind_check;
alter table public.activity
  add constraint activity_kind_check check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'kai_pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'merged_unpassed', 'sprint_done', 'standup_posted', 'review_approved', 'memory_noted'
  ));

-- Defense for a browser read: an event of a note the user deleted is not visible (the select policy of memories hides deleted rows,
-- and a policy subquery runs with the caller's rights). The dashboard reads the feed with the secret key and filters the same way.
drop policy "activity_select_own" on public.activity;
create policy "activity_select_own" on public.activity
  for select to authenticated
  using (
    (select auth.uid()) = user_id
    and (memory_id is null or exists (select 1 from public.memories m where m.id = memory_id))
  );

-- Writes one note. Returns 'inserted' (new topic: feed event written, notes over 8 evicted), 'updated' (active topic: text, kind,
-- source and time replaced, no event) or 'deleted' (the user deleted this topic: nothing is written, ever).
-- One transaction under an advisory lock per (user, persona): two writers cannot both pass the limit.
-- Raises if the ticket run or the sprint run is not the user's, or the persona is unknown.
-- security invoker: runs with the rights of service_role.
create function public.upsert_memory(
  p_user_id uuid,
  p_persona_id uuid,
  p_topic text,
  p_kind text,
  p_note text,
  p_source text,
  p_ticket_run_id uuid,
  p_sprint_run_id uuid
) returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_inserted boolean;
  v_persona text;
begin
  if p_kind is null or p_kind not in ('strength', 'work_on') then
    raise exception 'upsert_memory: bad kind' using errcode = 'check_violation';
  end if;
  if p_topic is null or p_note is null or p_source is null or p_sprint_run_id is null then
    raise exception 'upsert_memory: missing input' using errcode = 'check_violation';
  end if;
  select lower(name) into v_persona from public.personas where id = p_persona_id;
  if v_persona is null then
    raise exception 'upsert_memory: unknown persona' using errcode = 'foreign_key_violation';
  end if;
  if not exists (select 1 from public.sprint_runs s where s.id = p_sprint_run_id and s.user_id = p_user_id) then
    raise exception 'upsert_memory: sprint run does not belong to the user' using errcode = 'foreign_key_violation';
  end if;
  if p_ticket_run_id is not null
     and not exists (select 1 from public.ticket_runs t where t.id = p_ticket_run_id and t.user_id = p_user_id) then
    raise exception 'upsert_memory: ticket run does not belong to the user' using errcode = 'foreign_key_violation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('memories:' || p_user_id::text || ':' || p_persona_id::text, 0));

  -- A conflict with a deleted row updates nothing and returns no row. (xmax = 0) is true only for a freshly inserted row.
  insert into public.memories as m (user_id, persona_id, topic, kind, note, source, ticket_run_id)
  values (p_user_id, p_persona_id, p_topic, p_kind, p_note, p_source, p_ticket_run_id)
  on conflict (user_id, persona_id, topic) do update
  set kind = excluded.kind,
      note = excluded.note,
      source = excluded.source,
      ticket_run_id = excluded.ticket_run_id,
      updated_at = now()
  where m.deleted_at is null
  returning m.id, (m.xmax = 0) into v_id, v_inserted;

  if v_id is null then
    return 'deleted';
  end if;
  if not v_inserted then
    return 'updated';
  end if;

  -- Over 8 active notes of this persona: the least recently updated ones are removed for good (a deleted note keeps its key).
  delete from public.memories d
  where d.id in (
    select o.id from public.memories o
    where o.user_id = p_user_id and o.persona_id = p_persona_id and o.deleted_at is null and o.id <> v_id
    order by o.updated_at desc, o.created_at desc, o.id desc
    offset 7
  );

  insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, url, dedupe_key, memory_id)
  values (p_user_id, p_sprint_run_id, null, 'memory_noted',
          jsonb_build_object('persona', v_persona, 'topic', p_topic, 'kind', p_kind),
          null, 'memory_noted:' || v_id::text, v_id)
  on conflict (user_id, dedupe_key) do nothing;
  return 'inserted';
end;
$$;

revoke all on function public.upsert_memory(uuid, uuid, text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.upsert_memory(uuid, uuid, text, text, text, text, uuid, uuid) to service_role;
