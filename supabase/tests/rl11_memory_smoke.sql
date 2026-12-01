-- RL-11 smoke test of public.upsert_memory against a real local database (CI job `migrations`, after all migrations are applied).
-- Everything happens in one transaction that is rolled back at the end; no keys, no external services.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl11_memory_smoke.sql
begin;

do $$
declare
  c_user constant uuid := 'f0000000-0000-4000-8000-000000000001';
  c_other constant uuid := 'f0000000-0000-4000-8000-000000000002';
  c_kai constant uuid := '00000000-0000-4000-8000-000000000302';
  v_sprint uuid;
  v_ticket uuid;
  v_sprint_run uuid;
  v_ticket_run uuid;
  v_other_sprint_run uuid;
  v_other_ticket_run uuid;
  v_out text;
  v_n integer;
  v_row public.memories;
begin
  if (select count(*) from public.personas) <> 3 then
    raise exception 'smoke: expected 3 personas, found %', (select count(*) from public.personas);
  end if;

  -- A test user and the minimal progress rows, on the existing content (first sprint and one of its tickets).
  insert into auth.users (id) values (c_user);
  insert into public.users (id, github_id, github_login) values (c_user, 9000000001, 'rl11-smoke');
  select id into v_sprint from public.sprints order by position limit 1;
  select id into v_ticket from public.tickets where sprint_id = v_sprint order by position limit 1;
  if v_sprint is null or v_ticket is null then
    raise exception 'smoke: no sprint or ticket content in the database';
  end if;
  insert into public.sprint_runs (user_id, sprint_id) values (c_user, v_sprint) returning id into v_sprint_run;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id) values (c_user, v_sprint_run, v_ticket) returning id into v_ticket_run;

  -- 1. first write: inserted, one row, one feed event without text
  v_out := public.upsert_memory(c_user, c_kai, 'red_runs', 'work_on', 'first text', 'merge:' || v_ticket_run::text, v_ticket_run, v_sprint_run);
  if v_out <> 'inserted' then raise exception 'smoke: first call returned %, expected inserted', v_out; end if;
  select * into v_row from public.memories where user_id = c_user and persona_id = c_kai and topic = 'red_runs';
  if v_row.id is null or v_row.note <> 'first text' or v_row.kind <> 'work_on' or v_row.deleted_at is not null or v_row.ticket_run_id <> v_ticket_run then
    raise exception 'smoke: stored row is not as written';
  end if;
  select count(*) into v_n from public.activity where user_id = c_user and kind = 'memory_noted' and memory_id = v_row.id and dedupe_key = 'memory_noted:' || v_row.id::text;
  if v_n <> 1 then raise exception 'smoke: expected 1 memory_noted event, found %', v_n; end if;
  if exists (select 1 from public.activity where memory_id = v_row.id and params::text like '%first text%') then
    raise exception 'smoke: the event holds the note text';
  end if;

  -- 2. second write of the same topic: updated, no new event
  v_out := public.upsert_memory(c_user, c_kai, 'red_runs', 'strength', 'second text', 'merge:' || v_ticket_run::text, v_ticket_run, v_sprint_run);
  if v_out <> 'updated' then raise exception 'smoke: second call returned %, expected updated', v_out; end if;
  select * into v_row from public.memories where id = v_row.id;
  if v_row.note <> 'second text' or v_row.kind <> 'strength' then raise exception 'smoke: the update did not change the row'; end if;
  select count(*) into v_n from public.activity where user_id = c_user and kind = 'memory_noted';
  if v_n <> 1 then raise exception 'smoke: an update wrote an event (found %)', v_n; end if;
  select count(*) into v_n from public.memories where user_id = c_user;
  if v_n <> 1 then raise exception 'smoke: expected 1 note, found %', v_n; end if;

  -- 3. the user deletes the note: the same topic never comes back
  update public.memories set deleted_at = now() where id = v_row.id;
  v_out := public.upsert_memory(c_user, c_kai, 'red_runs', 'work_on', 'third text', 'merge:' || v_ticket_run::text, v_ticket_run, v_sprint_run);
  if v_out <> 'deleted' then raise exception 'smoke: call after delete returned %, expected deleted', v_out; end if;
  select * into v_row from public.memories where id = v_row.id;
  if v_row.note <> 'second text' or v_row.deleted_at is null then raise exception 'smoke: a deleted note was changed'; end if;
  select count(*) into v_n from public.activity where user_id = c_user and kind = 'memory_noted';
  if v_n <> 1 then raise exception 'smoke: a deleted topic wrote an event (found %)', v_n; end if;

  -- 4. a real ticket run of another user (created the same way as the first) is refused
  insert into auth.users (id) values (c_other);
  insert into public.users (id, github_id, github_login) values (c_other, 9000000002, 'rl11-smoke-other');
  insert into public.sprint_runs (user_id, sprint_id) values (c_other, v_sprint) returning id into v_other_sprint_run;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id) values (c_other, v_other_sprint_run, v_ticket) returning id into v_other_ticket_run;
  begin
    perform public.upsert_memory(c_user, c_kai, 'first_try', 'strength', 'x', 'merge:x', v_other_ticket_run, v_sprint_run);
    raise exception 'smoke: a foreign ticket run was accepted';
  exception when foreign_key_violation then
    if sqlerrm not like '%ticket run does not belong%' then
      raise exception 'smoke: foreign run refused by another check: %', sqlerrm;
    end if;
  end;
end;
$$;

rollback;
