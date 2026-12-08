-- RL-17 smoke test of repo_incidents, repo_incident_record and repo_incidents_redact_expired against a real local database
-- (CI job `migrations`, after all migrations are applied). One transaction, rolled back at the end; no keys, no external services.
-- Run: psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl17_smoke.sql
begin;

do $$
declare
  c_user constant uuid := '17171717-0000-4000-8000-000000000001';
  c_other constant uuid := '17171717-0000-4000-8000-000000000002';
  r jsonb;
  v_id uuid;
  v_n integer;
  v_path text;
begin
  insert into auth.users (id) values (c_user), (c_other);
  insert into public.users (id, github_id, github_login) values (c_user, 9000000171, 'rl17-smoke'), (c_other, 9000000172, 'rl17-smoke-other');

  -- 1. a new incident is created; the same run again changes nothing
  r := public.repo_incident_record(c_user, 170001, 1, '.github/workflows/evil.yml', 'push', 'foreign_workflow', true);
  if (r ->> 'created') <> 'true' or (r ->> 'suppressed') <> 'false' or r ->> 'id' is null then raise exception 'smoke 1: first record %', r; end if;
  r := public.repo_incident_record(c_user, 170001, 1, '.github/workflows/evil.yml', 'push', 'foreign_workflow', true);
  if (r ->> 'created') <> 'false' or r ->> 'id' is not null then raise exception 'smoke 1: repeat %', r; end if;
  select count(*) into v_n from public.repo_incidents where repo_id = 170001;
  if v_n <> 1 then raise exception 'smoke 1: % rows', v_n; end if;

  -- 2. github_run: the first is told, the second of the same repository within a day is suppressed, another repository is not
  r := public.repo_incident_record(c_user, 170002, 10, 'dynamic/pages/pages-build-deployment', 'dynamic', 'github_run', false);
  if (r ->> 'suppressed') <> 'false' then raise exception 'smoke 2: first github_run suppressed'; end if;
  r := public.repo_incident_record(c_user, 170002, 11, 'dynamic/pages/pages-build-deployment', 'dynamic', 'github_run', false);
  if (r ->> 'created') <> 'true' or (r ->> 'suppressed') <> 'true' then raise exception 'smoke 2: second github_run %', r; end if;
  if (select suppressed_at from public.repo_incidents where id = (r ->> 'id')::uuid) is null then raise exception 'smoke 2: suppressed_at empty'; end if;
  r := public.repo_incident_record(c_other, 170003, 12, 'dynamic/pages/pages-build-deployment', 'dynamic', 'github_run', false);
  if (r ->> 'suppressed') <> 'false' then raise exception 'smoke 2: another repository suppressed'; end if;

  -- 3. foreign_workflow is never suppressed, also after a foreign_workflow or github_run of the same repository
  r := public.repo_incident_record(c_user, 170001, 2, '.github/workflows/evil2.yml', 'push', 'foreign_workflow', false);
  if (r ->> 'suppressed') <> 'false' then raise exception 'smoke 3: foreign_workflow suppressed'; end if;
  r := public.repo_incident_record(c_user, 170002, 13, '.github/workflows/evil.yml', 'push', 'foreign_workflow', false);
  if (r ->> 'suppressed') <> 'false' then raise exception 'smoke 3: foreign_workflow after github_run suppressed'; end if;

  -- 4. a path of 300 characters is cut to 200
  r := public.repo_incident_record(c_user, 170004, 20, repeat('a', 300), 'push', 'foreign_workflow', false);
  select char_length(path) into v_n from public.repo_incidents where id = (r ->> 'id')::uuid;
  if v_n <> 200 then raise exception 'smoke 4: path length %', v_n; end if;

  -- 5. retention: only old rows lose the path; the row stays; bad limits are refused
  update public.repo_incidents set created_at = now() - interval '40 days' where repo_id = 170004;
  v_n := public.repo_incidents_redact_expired(30, 100);
  if v_n <> 1 then raise exception 'smoke 5: returned %', v_n; end if;
  select path into v_path from public.repo_incidents where repo_id = 170004;
  if v_path is not null then raise exception 'smoke 5: old path kept'; end if;
  if (select count(*) from public.repo_incidents where repo_id = 170004) <> 1 then raise exception 'smoke 5: row lost'; end if;
  if (select count(*) from public.repo_incidents where repo_id <> 170004 and path is null) <> 0 then raise exception 'smoke 5: fresh path blanked'; end if;
  if public.repo_incidents_redact_expired(30, 100) <> 0 then raise exception 'smoke 5: second call changed rows'; end if;
  begin
    perform public.repo_incidents_redact_expired(30, 0);
    raise exception 'smoke 5: zero limit accepted';
  exception when raise_exception then
    if sqlerrm like 'smoke 5%' then raise; end if;
  end;
  begin
    perform public.repo_incidents_redact_expired(0, 10);
    raise exception 'smoke 5: zero days accepted';
  exception when raise_exception then
    if sqlerrm like 'smoke 5%' then raise; end if;
  end;

  -- 6. deleting the user deletes his incidents and only his
  delete from public.users where id = c_user;
  select count(*) into v_n from public.repo_incidents where user_id = c_user;
  if v_n <> 0 then raise exception 'smoke 6: % incidents left', v_n; end if;
  if (select count(*) from public.repo_incidents where user_id = c_other) <> 1 then raise exception 'smoke 6: other user touched'; end if;
end $$;

-- 7. client roles: no table, no functions (42501)
set local role anon;
do $$
begin
  perform count(*) from public.repo_incidents;
  raise exception 'smoke 7: anon read the table';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform public.repo_incident_record('17171717-0000-4000-8000-000000000002', 1, 1, 'x', 'push', 'foreign_workflow', false);
  raise exception 'smoke 7: anon recorded';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform public.repo_incidents_redact_expired(30, 10);
  raise exception 'smoke 7: anon redacted';
exception when insufficient_privilege then null;
end $$;
reset role;
set local role authenticated;
do $$
begin
  perform count(*) from public.repo_incidents;
  raise exception 'smoke 7: authenticated read the table';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform public.repo_incident_record('17171717-0000-4000-8000-000000000002', 1, 1, 'x', 'push', 'foreign_workflow', false);
  raise exception 'smoke 7: authenticated recorded';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform public.repo_incidents_redact_expired(30, 10);
  raise exception 'smoke 7: authenticated redacted';
exception when insufficient_privilege then null;
end $$;
reset role;

rollback;
