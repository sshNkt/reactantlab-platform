-- RL-18 smoke test of the beta access list, the sign-in capture, the access_opened_at trigger and the funnel view against a real local
-- database (CI job `migrations`, after all migrations are applied). One transaction, rolled back at the end; no keys, no external services.
-- Only made-up logins. Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl18_smoke.sql
begin;

do $$
declare
  c_a constant uuid := 'f0000000-0000-4000-8000-000000000181';
  c_b constant uuid := 'f0000000-0000-4000-8000-000000000182';
  c_c constant uuid := 'f0000000-0000-4000-8000-000000000183';
  c_d constant uuid := 'f0000000-0000-4000-8000-000000000184';
  c_e constant uuid := 'f0000000-0000-4000-8000-000000000185';
  c_f constant uuid := 'f0000000-0000-4000-8000-000000000186';
  v_out jsonb;
  v_status text;
  v_opened timestamptz;
  v_used_by uuid;
  v_n integer;
  v_sprint1 uuid;
  v_sprint2 uuid;
  v_run1 uuid;
  v_ticket1 uuid;
  v_ticket2 uuid;
  v_tr1 uuid;
  v_tr2 uuid;
  v_row private.funnel_users;
  f text;
  t text;
begin
  -- 1. nobody but service_role may touch the table, the view and the public function; private functions: nobody
  foreach t in array array['public.beta_access', 'private.funnel_users'] loop
    foreach f in array array['select', 'insert', 'update', 'delete', 'references'] loop
      if has_table_privilege('anon', t, f) or has_table_privilege('authenticated', t, f) then
        raise exception 'smoke 1: % is open to a client role for %', t, f;
      end if;
    end loop;
  end loop;
  if not has_table_privilege('service_role', 'public.beta_access', 'select') then raise exception 'smoke 1: service_role cannot read beta_access'; end if;
  if has_function_privilege('anon', 'public.beta_claim_signup(uuid, bigint, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.beta_claim_signup(uuid, bigint, text, text, text)', 'execute') then
    raise exception 'smoke 1: beta_claim_signup is open to a client role';
  end if;
  if not has_function_privilege('service_role', 'public.beta_claim_signup(uuid, bigint, text, text, text)', 'execute') then
    raise exception 'smoke 1: beta_claim_signup is closed to service_role';
  end if;
  foreach f in array array['private.beta_add_invitee(text, integer, text, text)', 'private.beta_reinvite(text)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'smoke 1: % is open to a client role', f;
    end if;
  end loop;
  if (select relrowsecurity from pg_class where oid = 'public.beta_access'::regclass) is not true then raise exception 'smoke 1: RLS is off'; end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'beta_access') then raise exception 'smoke 1: a policy exists'; end if;

  -- 2. the table refuses a wrong login format and a second row of the same login
  begin
    insert into public.beta_access (github_login, wave) values ('Upper', 1);
    raise exception 'smoke 2: upper case accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.beta_access (github_login, wave) values ('@at', 1);
    raise exception 'smoke 2: leading at accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.beta_access (github_login, wave) values (repeat('a', 40), 1);
    raise exception 'smoke 2: 40 characters accepted';
  exception when check_violation then null;
  end;
  insert into public.beta_access (github_login, wave, contact, note) values ('smoke-invited', 1, '<telegram>', 'smoke');
  begin
    insert into public.beta_access (github_login, wave) values ('smoke-invited', 2);
    raise exception 'smoke 2: duplicate login accepted';
  exception when unique_violation then null;
  end;

  -- 3. sign-in of an invited user (login in another case): created, active, row taken, time of opening written
  insert into auth.users (id) values (c_a), (c_b), (c_c), (c_d), (c_e), (c_f);
  v_out := public.beta_claim_signup(c_a, 9000000181, 'Smoke-Invited', null, null);
  if v_out ->> 'created' <> 'true' or v_out ->> 'access_status' <> 'active' then raise exception 'smoke 3 first: %', v_out; end if;
  select access_status, access_opened_at into v_status, v_opened from public.users where id = c_a;
  if v_status <> 'active' or v_opened is null then raise exception 'smoke 3: status % opened %', v_status, v_opened; end if;
  select used_by into v_used_by from public.beta_access where github_login = 'smoke-invited';
  if v_used_by is distinct from c_a or (select used_at from public.beta_access where github_login = 'smoke-invited') is null then
    raise exception 'smoke 3: the row was not taken';
  end if;
  if (select github_login from public.users where id = c_a) <> 'Smoke-Invited' then raise exception 'smoke 3: login case changed'; end if;

  -- 4. a second call changes nothing and takes nothing; a closed access stays closed (an existing user is never touched)
  v_out := public.beta_claim_signup(c_a, 9000000181, 'smoke-invited', null, null);
  if v_out ->> 'created' <> 'false' then raise exception 'smoke 4 second: %', v_out; end if;
  update public.users set access_status = 'waiting' where id = c_a;
  v_out := public.beta_claim_signup(c_a, 9000000181, 'smoke-invited', null, null);
  if v_out ->> 'created' <> 'false' or (select access_status from public.users where id = c_a) <> 'waiting' then
    raise exception 'smoke 4 after close: %', v_out;
  end if;

  -- 5. the one-time row: another account with the same login (a renamed account) gets `waiting`
  v_out := public.beta_claim_signup(c_b, 9000000182, 'smoke-invited', null, null);
  if v_out ->> 'created' <> 'true' or v_out ->> 'access_status' <> 'waiting' then raise exception 'smoke 5: %', v_out; end if;
  if (select used_by from public.beta_access where github_login = 'smoke-invited') is distinct from c_a then raise exception 'smoke 5: the row was taken again'; end if;

  -- 6. sign-in without an invitation: waiting, no opening time
  v_out := public.beta_claim_signup(c_c, 9000000183, 'smoke-stranger', null, null);
  if v_out ->> 'access_status' <> 'waiting' then raise exception 'smoke 6: %', v_out; end if;
  if (select access_opened_at from public.users where id = c_c) is not null then raise exception 'smoke 6: opening time set'; end if;

  -- 7. trigger: the first opening writes the time, a later reopening keeps it
  update public.users set access_status = 'active' where id = c_c;
  if (select access_opened_at from public.users where id = c_c) is null then raise exception 'smoke 7: first opening not written'; end if;
  update public.users set access_opened_at = now() - interval '1 day' where id = c_c;
  v_opened := (select access_opened_at from public.users where id = c_c);
  update public.users set access_status = 'waiting' where id = c_c;
  update public.users set access_status = 'active' where id = c_c;
  if (select access_opened_at from public.users where id = c_c) is distinct from v_opened then raise exception 'smoke 7: time overwritten'; end if;
  -- a user that was active before the column existed (null) is not filled by an update that keeps `active`
  update public.users set access_opened_at = null where id = c_c;
  update public.users set access_status = 'active' where id = c_c;
  if (select access_opened_at from public.users where id = c_c) is not null then raise exception 'smoke 7: legacy active user filled'; end if;

  -- 8. the owner adds an invitee who has signed in before: a waiting user is opened and the row is marked
  v_out := private.beta_add_invitee('  Smoke-Stranger ', 2, '<telegram>', null);
  -- c_c is active now (step 7), so only the mark is set
  if v_out ->> 'opened' <> 'false' or v_out ->> 'attached' <> 'true' then raise exception 'smoke 8 active: %', v_out; end if;
  update public.users set access_status = 'waiting' where id = c_c;
  if private.beta_reinvite('smoke-stranger') <> 1 or private.beta_reinvite('smoke-stranger') <> 0 then raise exception 'smoke 8: reinvite count'; end if;
  if (select used_by from public.beta_access where github_login = 'smoke-stranger') is not null then raise exception 'smoke 8: row not freed'; end if;
  v_out := public.beta_claim_signup(c_c, 9000000183, 'smoke-stranger', null, null);
  if v_out ->> 'created' <> 'false' then raise exception 'smoke 8 reinvite: %', v_out; end if;
  -- a waiting user, then the invitee is added
  v_out := public.beta_claim_signup(c_d, 9000000184, 'smoke-late', null, null);
  if v_out ->> 'access_status' <> 'waiting' then raise exception 'smoke 8 late signup: %', v_out; end if;
  v_out := private.beta_add_invitee('smoke-late', 2, '<telegram>', 'note');
  if v_out ->> 'opened' <> 'true' then raise exception 'smoke 8 late: %', v_out; end if;
  select access_status, access_opened_at into v_status, v_opened from public.users where id = c_d;
  if v_status <> 'active' or v_opened is null then raise exception 'smoke 8: late user not opened'; end if;
  if (select used_by from public.beta_access where github_login = 'smoke-late') is distinct from c_d then raise exception 'smoke 8: late row not marked'; end if;
  -- an account being deleted is not opened
  perform public.beta_claim_signup(c_e, 9000000185, 'smoke-gone', null, null);
  update public.users set deletion_started_at = now() where id = c_e;
  v_out := private.beta_add_invitee('smoke-gone', 1, null, null);
  if v_out ->> 'opened' <> 'false' or (select access_status from public.users where id = c_e) <> 'waiting' then raise exception 'smoke 8 gone: %', v_out; end if;
  -- reinvite of a row that was never used changes nothing
  if private.beta_reinvite('smoke-gone') <> 0 then raise exception 'smoke 8: reinvite of a free row'; end if;

  -- 9. cascade: the row disappears with the account, and the same login signs in as waiting afterwards
  delete from auth.users where id = c_d;
  insert into auth.users (id) values (c_d);
  if exists (select 1 from public.beta_access where github_login = 'smoke-late') then raise exception 'smoke 9: row kept after the account is gone'; end if;
  perform public.beta_claim_signup(c_d, 9000000184, 'smoke-late', null, null);
  if (select access_status from public.users where id = c_d) <> 'waiting' then raise exception 'smoke 9: signed in again as not waiting'; end if;

  -- 10. the funnel view: sprint 1 start needs a repository; the times come from the right places
  select id into v_sprint1 from public.sprints where position = 1 order by created_at limit 1;
  select id into v_sprint2 from public.sprints where position = 2 order by created_at limit 1;
  select id into v_ticket1 from public.tickets where sprint_id = v_sprint1 order by position limit 1;
  select id into v_ticket2 from public.tickets where sprint_id = v_sprint1 order by position offset 1 limit 1;
  if v_sprint1 is null or v_ticket1 is null or v_ticket2 is null then raise exception 'smoke 10: no sprint or ticket content'; end if;
  -- a run without a repository is not a start
  perform public.beta_claim_signup(c_f, 9000000186, 'smoke-funnel', null, null);
  insert into public.sprint_runs (user_id, sprint_id) values (c_f, v_sprint1);
  select * into v_row from private.funnel_users where user_id = c_f;
  if v_row.s1_started_at is not null then raise exception 'smoke 10: a run without a repository counts as a start'; end if;
  delete from public.sprint_runs where user_id = c_f;

  insert into public.sprint_runs (user_id, sprint_id, repo, repo_id, created_at, completed_at)
  values (c_f, v_sprint1, 'o/smoke', 181001, now() - interval '5 hours', now() - interval '1 hour') returning id into v_run1;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id, branch_pushed_at, merged_at) values
    (c_f, v_run1, v_ticket1, now() - interval '4 hours', now() - interval '2 hours') returning id into v_tr1;
  insert into public.ticket_runs (user_id, sprint_run_id, ticket_id, branch_pushed_at, merged_at) values
    (c_f, v_run1, v_ticket2, now() - interval '3 hours', now() - interval '90 minutes') returning id into v_tr2;
  insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, dedupe_key, created_at) values
    (c_f, v_run1, null, 'joined', '{}', 'smoke:joined', now() - interval '270 minutes'),
    (c_f, v_run1, v_tr1, 'pr_opened', '{}', 'smoke:pr1', now() - interval '200 minutes'),
    (c_f, v_run1, v_tr1, 'kai_pr_opened', '{}', 'smoke:kai', now() - interval '250 minutes'),
    (c_f, v_run1, v_tr1, 'tests_result', '{"status":"failed"}', 'smoke:t1', now() - interval '190 minutes'),
    (c_f, v_run1, v_tr1, 'tests_result', '{"status":"passed"}', 'smoke:t2', now() - interval '180 minutes'),
    (c_f, v_run1, v_tr2, 'tests_result', '{"passed":3,"total":3}', 'smoke:t3', now() - interval '170 minutes');
  select * into v_row from private.funnel_users where user_id = c_f;
  if v_row.s1_started_at <> now() - interval '5 hours' then raise exception 'smoke 10: start'; end if;
  if v_row.s1_joined_at <> now() - interval '270 minutes' then raise exception 'smoke 10: joined'; end if;
  if v_row.s1_first_ticket_pushed_at <> now() - interval '4 hours' or v_row.s1_pushed_at <> now() - interval '4 hours' then raise exception 'smoke 10: push'; end if;
  if v_row.s1_pr_opened_at <> now() - interval '200 minutes' then raise exception 'smoke 10: the PR of Kai counted or the PR is wrong'; end if;
  if v_row.s1_green_tests_at <> now() - interval '180 minutes' then raise exception 'smoke 10: green tests %', v_row.s1_green_tests_at; end if;
  if v_row.s1_merged_at <> now() - interval '2 hours' then raise exception 'smoke 10: merge'; end if;
  if v_row.s1_completed_at <> now() - interval '1 hour' then raise exception 'smoke 10: completed'; end if;
  if v_row.s2_started_at is not null then raise exception 'smoke 10: sprint 2 start without a run'; end if;
  -- a row without the status key counts as green when it is the earliest one
  delete from public.activity where dedupe_key in ('smoke:t1', 'smoke:t2');
  select * into v_row from private.funnel_users where user_id = c_f;
  if v_row.s1_green_tests_at <> now() - interval '170 minutes' then raise exception 'smoke 10: a tests row without status is not green'; end if;
  if v_sprint2 is not null then
    insert into public.sprint_runs (user_id, sprint_id, repo, repo_id, created_at) values (c_f, v_sprint2, 'o/smoke', 181001, now() - interval '30 minutes');
    select * into v_row from private.funnel_users where user_id = c_f;
    if v_row.s2_started_at <> now() - interval '30 minutes' then raise exception 'smoke 10: sprint 2 start'; end if;
  end if;
  -- the wave and the deletion mark are in the view
  perform private.beta_add_invitee('smoke-funnel', 7, null, null);
  select * into v_row from private.funnel_users where user_id = c_f;
  if v_row.wave is distinct from 7 then raise exception 'smoke 10: wave %', v_row.wave; end if;
  select count(*) into v_n from private.funnel_users where user_id in (c_a, c_b, c_c, c_d, c_e, c_f);
  if v_n <> 6 then raise exception 'smoke 10: % rows, expected one per user', v_n; end if;

  -- 11. one row per user: a second invitation for a user who already holds one is not attached (no unique error), the user is
  -- still one row in the funnel; the unique index refuses a direct second binding
  -- c_a holds 'smoke-invited'; the renamed login 'smoke-renamed' is added for him
  update public.users set github_login = 'smoke-renamed' where id = c_a;
  v_out := private.beta_add_invitee('smoke-renamed', 2, null, null);
  if v_out ->> 'attached' <> 'false' or v_out ->> 'reason' <> 'user_already_has_invitation' or v_out ->> 'opened' <> 'true' then
    raise exception 'smoke 11 second invitation: %', v_out;
  end if;
  if exists (select 1 from public.beta_access where github_login = 'smoke-renamed') then raise exception 'smoke 11: the row of the new login must be deleted, not left free or attached'; end if;
  select count(*) into v_n from public.beta_access where used_by = c_a;
  if v_n <> 1 then raise exception 'smoke 11: % rows for one user', v_n; end if;
  select count(*) into v_n from private.funnel_users where user_id = c_a;
  if v_n <> 1 then raise exception 'smoke 11: % funnel rows for one user', v_n; end if;
  insert into public.beta_access (github_login, wave) values ('smoke-direct', 2);
  begin
    update public.beta_access set used_at = now(), used_by = c_a where github_login = 'smoke-direct';
    raise exception 'smoke 11: second binding accepted';
  exception when unique_violation then null;
  end;
  delete from public.beta_access where github_login = 'smoke-direct';
  -- reinvite frees the first row
  if private.beta_reinvite('smoke-invited') <> 1 then raise exception 'smoke 11: reinvite'; end if;

  -- 12. github_id of another user: the function fails (no row for p_id); a repeated call of an existing id still returns created=false
  v_out := public.beta_claim_signup(c_a, 9000000181, 'smoke-renamed', null, null);
  if v_out ->> 'created' <> 'false' then raise exception 'smoke 12: repeated call %', v_out; end if;
  insert into auth.users (id) values ('f0000000-0000-4000-8000-000000000187');
  begin
    perform public.beta_claim_signup('f0000000-0000-4000-8000-000000000187', 9000000181, 'smoke-clash', null, null);
    raise exception 'smoke 12: a github_id clash returned success';
  exception when raise_exception then
    if sqlerrm not like 'beta_claim_signup:%' then raise; end if;
  end;
end;
$$;

rollback;
