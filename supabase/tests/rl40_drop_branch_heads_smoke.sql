-- RL-40 smoke test of the second RL-25 migration (20261210120000_rl40_drop_branch_heads.sql) against a real local database
-- (CI job `migrations`, after all migrations are applied). One transaction, rolled back at the end; no keys, no external services.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl40_drop_branch_heads_smoke.sql
begin;

do $$
declare
  c_user constant uuid := 'f0000000-0000-4000-8000-000000000040';
  c_a constant text := repeat('a1', 20);
  c_b constant text := repeat('b2', 20);
  c_t0 constant timestamptz := now() - interval '1 hour';
  v_sprint uuid;
  v_ticket uuid;
  v_sprint_run uuid;
  v_run uuid;
  v_out jsonb;
  v_row public.ticket_runs;
  v_oid oid;
  v_n integer;
begin
  -- 1. the column and the old function are gone, the new one stays
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ticket_runs' and column_name = 'branch_heads') then
    raise exception 'smoke 1: ticket_runs.branch_heads still exists';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ticket_runs' and column_name = 'branch_obs') then
    raise exception 'smoke 1: ticket_runs.branch_obs is missing';
  end if;
  if to_regprocedure('public.ticket_record_branch_head(uuid, text, text)') is not null then raise exception 'smoke 2: the 3-argument function still exists'; end if;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'ticket_record_branch_head';
  if v_n is distinct from 1 then raise exception 'smoke 2: expected exactly one ticket_record_branch_head, found %', v_n; end if;
  v_oid := to_regprocedure('public.ticket_record_branch_head(uuid, text, text, timestamptz)');
  if v_oid is null then raise exception 'smoke 3: the 4-argument function is missing'; end if;

  -- 2. security invoker, empty search_path, execute only for service_role
  if exists (select 1 from pg_proc where oid = v_oid and (prosecdef or proconfig is distinct from array['search_path=""'])) then
    raise exception 'smoke 4: the function is security definer or has no empty search_path';
  end if;
  if not has_function_privilege('service_role', v_oid, 'execute') then raise exception 'smoke 5: service_role cannot execute'; end if;
  if has_function_privilege('anon', v_oid, 'execute') or has_function_privilege('authenticated', v_oid, 'execute') then
    raise exception 'smoke 5: a client role can execute';
  end if;
  if exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = v_oid and a.grantee = 0) then raise exception 'smoke 5: PUBLIC can execute'; end if;

  -- 3. the function still does its job (the observation of a branch is recorded), as service_role
  insert into auth.users (id) values (c_user);
  insert into public.users (id, github_id, github_login) values (c_user, 9000000040, 'rl40-smoke');
  select id into v_sprint from public.sprints order by position limit 1;
  select id into v_ticket from public.tickets where sprint_id = v_sprint order by position limit 1;
  if v_sprint is null or v_ticket is null then raise exception 'smoke: no sprint or ticket content in the database'; end if;
  insert into public.sprint_runs (user_id, sprint_id) values (c_user, v_sprint) returning id into v_sprint_run;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id) values (c_user, v_sprint_run, v_ticket) returning id into v_run;

  set local role service_role;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_a, c_t0);
  if v_out is distinct from '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 6: %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_b, c_t0);
  if v_out is distinct from '{"changed": false, "stale": true}'::jsonb then raise exception 'smoke 7: equal time must be stale, got %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', c_b, c_t0 + interval '1 minute');
  if v_out is distinct from '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 8: %', v_out; end if;
  v_out := public.ticket_record_branch_head(v_run, 'br', null, c_t0 + interval '2 minutes');
  if v_out is distinct from '{"changed": true, "stale": false}'::jsonb then raise exception 'smoke 9: %', v_out; end if;
  reset role;
  select * into v_row from public.ticket_runs where id = v_run;
  if v_row.branch_obs -> 'br' -> 'sha' is distinct from 'null'::jsonb then raise exception 'smoke 10: no tombstone, got %', v_row.branch_obs; end if;

  -- 4. client roles are refused (42501)
  begin
    set local role anon;
    perform public.ticket_record_branch_head(v_run, 'br', c_a, c_t0 + interval '3 minutes');
    reset role;
    raise exception 'smoke 11: anon could call the function';
  exception when insufficient_privilege then
    reset role;
  end;
  begin
    set local role authenticated;
    perform public.ticket_record_branch_head(v_run, 'br', c_a, c_t0 + interval '3 minutes');
    reset role;
    raise exception 'smoke 12: authenticated could call the function';
  exception when insufficient_privilege then
    reset role;
  end;
end;
$$;

rollback;
