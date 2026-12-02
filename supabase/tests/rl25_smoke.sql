-- RL-25 smoke test of public.ticket_record_branch_head (4 arguments) and of the GitHub rate pause against a real local database
-- (CI job `migrations`, after all migrations are applied). One transaction, rolled back at the end; no keys, no external services.
-- now() is fixed inside a transaction, so all times below are given relative to it.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl25_smoke.sql
begin;

do $$
declare
  c_user constant uuid := 'f0000000-0000-4000-8000-000000000025';
  c_a constant text := repeat('a1', 20);
  c_b constant text := repeat('b2', 20);
  c_c constant text := repeat('c3', 20);
  c_t0 constant timestamptz := now() - interval '1 hour';
  v_sprint uuid;
  v_ticket uuid;
  v_sprint_run uuid;
  v_run uuid;
  v_out jsonb;
  v_rev bigint;
  v_row public.ticket_runs;
  v_until timestamptz;
  v_until2 timestamptz;
begin
  insert into auth.users (id) values (c_user);
  insert into public.users (id, github_id, github_login) values (c_user, 9000000025, 'rl25-smoke');
  select id into v_sprint from public.sprints order by position limit 1;
  select id into v_ticket from public.tickets where sprint_id = v_sprint order by position limit 1;
  if v_sprint is null or v_ticket is null then raise exception 'smoke: no sprint or ticket content in the database'; end if;
  insert into public.sprint_runs (user_id, sprint_id) values (c_user, v_sprint) returning id into v_sprint_run;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id) values (c_user, v_sprint_run, v_ticket) returning id into v_run;

  -- 1. first write
  v_out := public.ticket_record_branch_head(v_run, 'br', c_a, c_t0);
  if v_out <> '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 1: %', v_out; end if;
  select * into v_row from public.ticket_runs where id = v_run;
  if v_row.branch_obs -> 'br' ->> 'sha' <> c_a or v_row.branch_heads ->> 'br' <> c_a then raise exception 'smoke 1: record is not as written'; end if;

  -- 2. an older observation does not roll back; equal time is stale too
  v_out := public.ticket_record_branch_head(v_run, 'br', c_b, c_t0 - interval '1 minute');
  if v_out <> '{"changed": false, "stale": true}'::jsonb then raise exception 'smoke 2 older: %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_b, c_t0);
  if v_out <> '{"changed": false, "stale": true}'::jsonb then raise exception 'smoke 2 equal: %', v_out; end if;
  if (select branch_obs -> 'br' ->> 'sha' from public.ticket_runs where id = v_run) <> c_a then raise exception 'smoke 2: rolled back'; end if;

  -- 3. the same sha, newer: nothing written (revision and `at` stay)
  select revision into v_rev from public.ticket_runs where id = v_run;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_a, c_t0 + interval '1 minute');
  if v_out <> '{"changed": false, "stale": false}'::jsonb then raise exception 'smoke 3: %', v_out; end if;
  if (select revision from public.ticket_runs where id = v_run) <> v_rev then raise exception 'smoke 3: revision moved'; end if;
  if (select (branch_obs -> 'br' ->> 'at')::timestamptz from public.ticket_runs where id = v_run) <> c_t0 then raise exception 'smoke 3: at moved'; end if;

  -- 4. a newer sha replaces; another branch is untouched
  perform public.ticket_record_branch_head(v_run, 'other', c_c, c_t0);
  v_out := public.ticket_record_branch_head(v_run, 'br', c_b, c_t0 + interval '2 minutes');
  if v_out <> '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 4: %', v_out; end if;
  select * into v_row from public.ticket_runs where id = v_run;
  if v_row.branch_obs -> 'br' ->> 'sha' <> c_b or v_row.branch_obs -> 'other' ->> 'sha' <> c_c then raise exception 'smoke 4: records'; end if;

  -- 5. tombstone: a late older push does not bring the branch back; a newer one (recreated) does
  v_out := public.ticket_record_branch_head(v_run, 'br', null, c_t0 + interval '3 minutes');
  if v_out <> '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 5 delete: %', v_out; end if;
  select * into v_row from public.ticket_runs where id = v_run;
  if v_row.branch_obs -> 'br' -> 'sha' <> 'null'::jsonb or v_row.branch_heads ? 'br' then raise exception 'smoke 5: no tombstone'; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_a, c_t0 + interval '2 minutes 30 seconds');
  if v_out <> '{"changed": false, "stale": true}'::jsonb then raise exception 'smoke 5 late push: %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', null, c_t0 + interval '2 minutes');
  if v_out <> '{"changed": false, "stale": true}'::jsonb then raise exception 'smoke 5 late delete: %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_a, c_t0 + interval '4 minutes');
  if v_out <> '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 5 recreated: %', v_out; end if;
  -- a late delete must not erase the record of the recreated branch
  v_out := public.ticket_record_branch_head(v_run, 'br', null, c_t0 + interval '3 minutes 30 seconds');
  if v_out <> '{"changed": false, "stale": true}'::jsonb or (select branch_obs -> 'br' ->> 'sha' from public.ticket_runs where id = v_run) <> c_a then
    raise exception 'smoke 5: a late delete erased the record';
  end if;

  -- 6. a tombstone older than a day is dropped by the next write
  update public.ticket_runs set branch_obs = branch_obs || jsonb_build_object('old', jsonb_build_object('sha', null, 'at', now() - interval '2 days')) where id = v_run;
  perform public.ticket_record_branch_head(v_run, 'br', c_b, c_t0 + interval '5 minutes');
  if (select branch_obs ? 'old' from public.ticket_runs where id = v_run) then raise exception 'smoke 6: old tombstone kept'; end if;

  -- 7. the future: refused; five minutes ahead is still accepted
  begin
    perform public.ticket_record_branch_head(v_run, 'br', c_c, now() + interval '6 minutes');
    raise exception 'smoke 7: a future observation was accepted';
  exception when raise_exception then
    if sqlerrm not like '%in the future%' then raise exception 'smoke 7: refused by another check: %', sqlerrm; end if;
  end;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_c, now() + interval '4 minutes');
  if v_out <> '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 7: %', v_out; end if;

  -- 8. bad input
  begin
    perform public.ticket_record_branch_head(v_run, 'br', 'not-a-sha', c_t0);
    raise exception 'smoke 8: a bad sha was accepted';
  exception when raise_exception then
    if sqlerrm not like '%bad input%' then raise exception 'smoke 8: refused by another check: %', sqlerrm; end if;
  end;

  -- Rate pause: one row, not paused at first
  if (select count(*) from public.github_rate_pause) <> 1 then raise exception 'smoke 9: expected one row'; end if;
  update public.github_rate_pause set paused_until = null;
  if public.github_rate_pause_get() is not null then raise exception 'smoke 9: paused without a pause'; end if;
  -- no wait given: 60 seconds
  v_until := public.github_rate_pause_set(null);
  if v_until <> now() + interval '60 seconds' or public.github_rate_pause_get() <> v_until then raise exception 'smoke 10: default 60 s, got %', v_until; end if;
  -- a shorter wait never shortens
  v_until2 := public.github_rate_pause_set(10);
  if v_until2 <> v_until then raise exception 'smoke 11: the pause moved backwards'; end if;
  -- a longer one extends
  v_until2 := public.github_rate_pause_set(600);
  if v_until2 <> now() + interval '600 seconds' then raise exception 'smoke 12: %', v_until2; end if;
  -- the ceiling is one hour
  v_until2 := public.github_rate_pause_set(999999);
  if v_until2 <> now() + interval '3600 seconds' then raise exception 'smoke 13: ceiling, got %', v_until2; end if;
  -- an expired pause is not reported
  update public.github_rate_pause set paused_until = now() - interval '1 second';
  if public.github_rate_pause_get() is not null then raise exception 'smoke 14: an expired pause is reported'; end if;
  -- a missing row is created again by set (not a silent null), forward only and capped as usual
  delete from public.github_rate_pause;
  v_until := public.github_rate_pause_set(999999);
  if v_until is null or v_until <> now() + interval '3600 seconds' then raise exception 'smoke 14b: missing row, got %', v_until; end if;
  if (select count(*) from public.github_rate_pause) <> 1 then raise exception 'smoke 14c: expected one row'; end if;
  -- the client roles cannot read the table
  if has_table_privilege('anon', 'public.github_rate_pause', 'select') or has_table_privilege('authenticated', 'public.github_rate_pause', 'select') then
    raise exception 'smoke 15: client roles can read the pause';
  end if;
end;
$$;

rollback;
