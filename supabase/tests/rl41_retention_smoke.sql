-- RL-41 smoke test of github_events_redact_expired against a real local database (CI job `migrations`, after all migrations are applied).
-- One transaction, rolled back at the end; no keys, no external services.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl41_retention_smoke.sql
begin;

do $$
declare
  f constant text := 'public.github_events_redact_expired(integer, integer)';
  v_n integer;
  v_def text;
  v_row record;
begin
  -- 1. grants: only service_role; no security definer
  if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then raise exception 'smoke 1: open to a client role'; end if;
  if not has_function_privilege('service_role', f, 'execute') then raise exception 'smoke 1: closed to service_role'; end if;
  if (select prosecdef from pg_proc where oid = f::regprocedure) then raise exception 'smoke 1: security definer'; end if;

  -- 2. three rows: old with payload, fresh, old but already blank
  insert into public.github_events (delivery_id, event, repo, repo_id, payload, received_at, processed_at)
  values
    ('rl41-old', 'push', 'o/p1-old', 410001, '{"a":1}'::jsonb, now() - interval '31 days', now() - interval '31 days'),
    ('rl41-fresh', 'push', 'o/p1-fresh', 410002, '{"a":2}'::jsonb, now() - interval '1 day', now()),
    ('rl41-blank', 'push', null, 410003, '{}'::jsonb, now() - interval '40 days', now() - interval '40 days');

  v_n := public.github_events_redact_expired(30, 100);
  if v_n <> 1 then raise exception 'smoke 2: returned %', v_n; end if;
  select * into v_row from public.github_events where delivery_id = 'rl41-old';
  if v_row.payload <> '{}'::jsonb or v_row.repo is not null then raise exception 'smoke 2: old row not blanked'; end if;
  if v_row.repo_id <> 410001 or v_row.processed_at is null then raise exception 'smoke 2: old row lost repo_id or processed_at'; end if;
  select * into v_row from public.github_events where delivery_id = 'rl41-fresh';
  if v_row.payload <> '{"a":2}'::jsonb or v_row.repo <> 'o/p1-fresh' then raise exception 'smoke 2: fresh row touched'; end if;
  if public.github_events_redact_expired(30, 100) <> 0 then raise exception 'smoke 2: second call changed rows'; end if;

  -- 3. the batch limit
  insert into public.github_events (delivery_id, event, repo, payload, received_at)
  select 'rl41-b' || g, 'push', 'o/x', '{"a":1}'::jsonb, now() - interval '50 days' from generate_series(1, 3) g;
  if public.github_events_redact_expired(30, 2) <> 2 then raise exception 'smoke 3: limit not honored'; end if;

  -- 4. bad arguments
  begin
    perform public.github_events_redact_expired(0, 10);
    raise exception 'smoke 4: zero days accepted';
  exception when raise_exception then
    if sqlerrm like 'smoke 4%' then raise; end if;
  end;
  begin
    perform public.github_events_redact_expired(30, 0);
    raise exception 'smoke 4: zero limit accepted';
  exception when raise_exception then
    if sqlerrm like 'smoke 4%' then raise; end if;
  end;

  -- 5. the partial index exists with the predicate of the functions
  select pg_get_indexdef(indexrelid) into v_def from pg_index where indexrelid = 'public.github_events_unredacted_idx'::regclass;
  if v_def not like '%(received_at)%' or v_def not like '%WHERE (payload <> ''{}''::jsonb)%' then raise exception 'smoke 5: index %', v_def; end if;
  if pg_get_functiondef(f::regprocedure) not like '%payload <> ''{}''::jsonb%' then raise exception 'smoke 5: function predicate differs'; end if;
end $$;

-- 6. a client role gets 42501
set local role anon;
do $$
begin
  perform public.github_events_redact_expired(30, 10);
  raise exception 'smoke 6: anon called it';
exception when insufficient_privilege then null;
end $$;
reset role;
set local role authenticated;
do $$
begin
  perform public.github_events_redact_expired(30, 10);
  raise exception 'smoke 6: authenticated called it';
exception when insufficient_privilege then null;
end $$;
reset role;

rollback;
