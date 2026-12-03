-- RL-16 smoke test of the account deletion functions against a real local database (CI job `migrations`, after all migrations are applied).
-- One transaction, rolled back at the end; no keys, no external services.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl16_smoke.sql
begin;

do $$
declare
  c_live constant uuid := 'f0000000-0000-4000-8000-000000000161';
  c_gone constant uuid := 'f0000000-0000-4000-8000-000000000162';
  v_sprint uuid;
  v_out jsonb;
  v_ok boolean;
  v_n integer;
  v_token timestamptz;
  f text;
begin
  -- 1. nobody but service_role may run the new functions
  foreach f in array array[
    'public.claim_github_event_v2(text, text, text, text, bigint, jsonb, integer)',
    'public.users_claim_deletion(uuid, integer)',
    'public.users_release_deletion(uuid, timestamptz, integer)',
    'public.github_events_redact_orphans(integer)'
  ] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then raise exception 'smoke 1: % is open to a client role', f; end if;
    if not has_function_privilege('service_role', f, 'execute') then raise exception 'smoke 1: % is closed to service_role', f; end if;
  end loop;

  -- 2. claim_github_event_v2 stores repo_id and behaves like the old function
  v_out := public.claim_github_event_v2('rl16-d1', 'push', null, 'o/r', 161001, '{"a":1}'::jsonb, 300);
  if v_out ->> 'status' <> 'claimed' then raise exception 'smoke 2 first: %', v_out; end if;
  v_out := public.claim_github_event_v2('rl16-d1', 'push', null, 'o/r', 161001, '{"a":1}'::jsonb, 300);
  if v_out ->> 'status' <> 'in_progress' then raise exception 'smoke 2 second: %', v_out; end if;
  if (select repo_id from public.github_events where delivery_id = 'rl16-d1') <> 161001 then raise exception 'smoke 2: repo_id'; end if;

  -- 3. lease of the deletion: needs the mark, one holder, released lease is free again
  insert into auth.users (id) values (c_live), (c_gone);
  insert into public.users (id, github_id, github_login) values (c_live, 9000000161, 'rl16-live'), (c_gone, 9000000162, 'rl16-gone');
  if public.users_claim_deletion(c_gone, 180) is not null then raise exception 'smoke 3: claimed without the mark'; end if;
  update public.users set deletion_started_at = now() where id = c_gone;
  v_token := public.users_claim_deletion(c_gone, 180);
  if v_token is null then raise exception 'smoke 3: first claim refused'; end if;
  if public.users_claim_deletion(c_gone, 180) is not null then raise exception 'smoke 3: second claim granted'; end if;
  -- a release with a foreign token changes nothing
  if public.users_release_deletion(c_gone, v_token - interval '1 second', 180) then raise exception 'smoke 3: foreign token released'; end if;
  if public.users_claim_deletion(c_gone, 180) is not null then raise exception 'smoke 3: claim after a foreign release'; end if;
  -- the owner releases, but only 60 s later the lease is over: an immediate claim still fails
  if not public.users_release_deletion(c_gone, v_token, 180) then raise exception 'smoke 3: own release refused'; end if;
  if public.users_claim_deletion(c_gone, 180) is not null then raise exception 'smoke 3: claim right after release granted'; end if;
  update public.users set deletion_claimed_at = now() - interval '181 seconds' where id = c_gone;
  if public.users_claim_deletion(c_gone, 180) is null then raise exception 'smoke 3: claim after the lease refused'; end if;

  -- 4. redact_orphans: a live repository keeps its payload, a marked user's, an unknown one and a repo_id-less one are blanked
  select id into v_sprint from public.sprints order by position limit 1;
  insert into public.sprint_runs (user_id, sprint_id, repo, repo_id) values (c_live, v_sprint, 'o/live', 161100);
  insert into public.github_events (delivery_id, event, repo, repo_id, payload) values
    ('rl16-live', 'push', 'o/live', 161100, '{"x":1}'),
    ('rl16-orphan', 'push', 'o/none', 161200, '{"x":1}'),
    ('rl16-norepo', 'push', null, null, '{"x":1}'),
    ('rl16-other', 'issues', 'o/live', 161100, '{"x":1}');
  select public.github_events_redact_orphans(1000) into v_n;
  if v_n < 3 then raise exception 'smoke 4: changed % rows', v_n; end if;
  if (select payload from public.github_events where delivery_id = 'rl16-live') = '{}'::jsonb then raise exception 'smoke 4: live payload blanked'; end if;
  if (select payload from public.github_events where delivery_id = 'rl16-orphan') <> '{}'::jsonb then raise exception 'smoke 4: orphan kept'; end if;
  if (select payload from public.github_events where delivery_id = 'rl16-norepo') <> '{}'::jsonb then raise exception 'smoke 4: repo_id-less kept'; end if;
  if (select payload from public.github_events where delivery_id = 'rl16-other') <> '{}'::jsonb then raise exception 'smoke 4: unhandled event kept'; end if;
  if (select repo from public.github_events where delivery_id = 'rl16-orphan') is not null then raise exception 'smoke 4: repo name kept'; end if;
  update public.users set deletion_started_at = now() where id = c_live;
  perform public.github_events_redact_orphans(1000);
  if (select payload from public.github_events where delivery_id = 'rl16-live') <> '{}'::jsonb then raise exception 'smoke 4: marked user payload kept'; end if;
  v_ok := public.github_events_redact_orphans(1000) = 0;
  if not v_ok then raise exception 'smoke 4: second pass changed rows'; end if;
end;
$$;

rollback;
