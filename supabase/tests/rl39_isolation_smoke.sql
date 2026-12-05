-- RL-39 smoke test of the data isolation between students against a real local database (CI job `migrations`, after all migrations).
-- What it proves: the row level security policies and the privileges of the client roles (`anon`, `authenticated`), i.e. everything
-- the browser can reach and what `loadRun` / the session / the gate rely on. What it does NOT prove: the filters of the queries that
-- the server makes with the secret key (service_role bypasses RLS) - those are covered by the stub tests (tests/isolation-*.test.ts: two
-- students in a fake that really filters, with a canary mode; tests/isolation-guard.test.ts lists every place that reads the database).
-- One transaction, rolled back at the end; no keys, no external services.
-- Run from the repository root (the catalog query file is read by a relative path, with `cat`):
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rl39_isolation_smoke.sql
-- The catalog checks live in supabase/queries/rl39_isolation_catalog.sql (the same file the owner runs on production); here they are
-- run three times: on the clean schema (must return nothing), and after planted violations (every check must fire, the policy checks each on
-- its own table). Not planted: client_role_bypassrls (changing BYPASSRLS of a role needs a superuser, which the CI role may not be).
begin;

-- 1. Two students with a full set of rows; B and the shape of the `loadRun` query; writes and foreign tables from the client roles.
do $$
declare
  c_a constant uuid := 'f3900000-0000-4000-8000-00000000000a';
  c_b constant uuid := 'f3900000-0000-4000-8000-00000000000b';
  -- The tables a student may read (policy <table>_select_own) and how many rows student B must see in each (A has MORE rows than B
  -- in several tables, so a leaked row changes the count). memories: B's deleted note is hidden by the policy; activity: the event of
  -- B's deleted note is hidden too (policy of 20261201120000_rl11_memories.sql).
  client_tables constant text[] := array['users', 'sprint_runs', 'ticket_runs', 'reviews', 'standups', 'chat_messages', 'memories', 'activity', 'ticket_blocks'];
  v_expect constant jsonb := '{"users":1,"sprint_runs":1,"ticket_runs":1,"reviews":1,"standups":1,"chat_messages":1,"memories":1,"activity":2,"ticket_blocks":1}';
  v_rows jsonb := '{}'::jsonb;
  v_uid uuid;
  v_tag text;
  v_sprint uuid;
  v_ticket uuid;
  v_persona uuid;
  v_id uuid;
  v_sr uuid;
  v_tr uuid;
  v_mem uuid;
  v_dead uuid;
  v_i integer;
  v_variant integer;
  v_role integer;
  v_n integer;
  v_t text;
  v_col text;
  v_other text;
  v_all text[];
  v_closed text[] := '{}';
  v_writes text[] := '{}';
  v_reads text[] := '{}';
  v_calls text[];
  v_sql text;
begin
  select id into v_sprint from public.sprints order by position limit 1;
  select id into v_ticket from public.tickets where sprint_id = v_sprint order by position limit 1;
  select id into v_persona from public.personas order by name limit 1;
  if v_sprint is null or v_ticket is null or v_persona is null then raise exception 'smoke 1: no sprint, ticket or persona content in the database'; end if;

  -- a. the rows of A (i = 1, more rows) and B (i = 2)
  for v_i in 1..2 loop
    v_uid := case v_i when 1 then c_a else c_b end;
    v_tag := case v_i when 1 then 'a' else 'b' end;
    insert into auth.users (id) values (v_uid);
    insert into public.users (id, github_id, github_login) values (v_uid, 9039000000 + v_i, 'rl39-' || v_tag);
    v_rows := v_rows || jsonb_build_object(v_tag || '.users', v_uid);
    insert into public.sprint_runs (user_id, sprint_id, repo, repo_id, created_at)
      values (v_uid, v_sprint, 'rl39/' || v_tag, 3900000 + v_i, now() - make_interval(days => 4 - v_i)) returning id into v_sr;
    v_rows := v_rows || jsonb_build_object(v_tag || '.sprint_runs', v_sr);
    insert into public.ticket_runs (user_id, sprint_run_id, ticket_id) values (v_uid, v_sr, v_ticket) returning id into v_tr;
    v_rows := v_rows || jsonb_build_object(v_tag || '.ticket_runs', v_tr);
    insert into public.reviews (user_id, ticket_run_id, head_sha, verdict, comment, status)
      values (v_uid, v_tr, repeat(case v_i when 1 then 'a' else 'b' end, 40), 'approve', 'rl39-comment-' || v_tag, 'done') returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.reviews', v_id);
    insert into public.standups (user_id, ticket_run_id) values (v_uid, v_tr) returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.standups', v_id);
    insert into public.chat_messages (user_id, ticket_run_id, role, content) values (v_uid, v_tr, 'user', 'rl39-question-' || v_tag) returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.chat_messages', v_id);
    if v_i = 1 then
      insert into public.chat_messages (user_id, ticket_run_id, role, content) values (v_uid, v_tr, 'kai', 'rl39-answer-a'), (v_uid, v_tr, 'user', 'rl39-question-a2');
    end if;
    insert into public.memories (user_id, persona_id, kind, topic, note, source) values (v_uid, v_persona, 'strength', 'live', 'rl39-note-' || v_tag, 'chat:rl39') returning id into v_mem;
    v_rows := v_rows || jsonb_build_object(v_tag || '.memories', v_mem);
    insert into public.memories (user_id, persona_id, kind, topic, note, source, deleted_at) values (v_uid, v_persona, 'strength', 'dead', 'rl39-deleted-' || v_tag, 'chat:rl39', now()) returning id into v_dead;
    v_rows := v_rows || jsonb_build_object(v_tag || '.memories_deleted', v_dead);
    insert into public.activity (user_id, sprint_run_id, kind) values (v_uid, v_sr, 'sprint_started') returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.activity', v_id);
    if v_i = 1 then
      insert into public.activity (user_id, sprint_run_id, kind) values (v_uid, v_sr, 'joined'), (v_uid, v_sr, 'sprint_done');
    end if;
    insert into public.activity (user_id, sprint_run_id, kind, memory_id) values (v_uid, v_sr, 'memory_noted', v_mem);
    insert into public.activity (user_id, sprint_run_id, kind, memory_id) values (v_uid, v_sr, 'memory_noted', v_dead) returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.activity_deleted', v_id);
    insert into public.ticket_blocks (user_id, ticket_run_id, head_sha, pr_number, reason) values (v_uid, v_tr, 'rl39' || v_tag, 1, 'secret_in_code') returning id into v_id;
    v_rows := v_rows || jsonb_build_object(v_tag || '.ticket_blocks', v_id);
    -- service-only tables: no client role may read them either
    insert into public.retro_feedback (user_id, sprint_run_id, skipped) values (v_uid, v_sr, true);
    insert into public.ai_calls (user_id, sprint_run_id, ticket_run_id, purpose, provider, model, estimated_cost_usd) values (v_uid, v_sr, v_tr, 'chat', 'rl39', 'rl39', 0);
    insert into public.github_events (delivery_id, event, payload, repo_id) values ('rl39-' || v_tag, 'push', '{}'::jsonb, 3900000 + v_i);
  end loop;

  -- The tables that are NOT for the client roles (everything else in public, taken from the catalog), and the statements that must fail.
  select array_agg(c.relname order by c.relname) into v_all
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p');
  select array_agg(t order by t) into v_closed from unnest(v_all) t where t <> all (client_tables);
  if v_closed is null or not (v_closed @> array['tickets', 'sprints', 'personas', 'projects', 'retro_feedback', 'ai_calls', 'github_events']) then
    raise exception 'smoke 1: the closed tables are not what was expected: %', v_closed;
  end if;
  if not (v_all @> client_tables) then raise exception 'smoke 1: a table of the client list does not exist'; end if;
  foreach v_t in array v_all loop
    select a.attname into v_col from pg_attribute a where a.attrelid = ('public.' || quote_ident(v_t))::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum limit 1;
    v_writes := v_writes || format('insert into public.%I default values', v_t) || format('update public.%I set %I = %I', v_t, v_col, v_col)
      || format('delete from public.%I', v_t) || format('truncate public.%I', v_t);
  end loop;
  foreach v_t in array client_tables loop
    foreach v_other in array array['b.', 'a.'] loop
      v_id := (v_rows ->> (v_other || v_t))::uuid;
      v_writes := v_writes || format('update public.%I set id = id where id = %L', v_t, v_id) || format('delete from public.%I where id = %L', v_t, v_id);
    end loop;
  end loop;
  foreach v_t in array v_closed loop v_reads := v_reads || format('select count(*) from public.%I', v_t); end loop;
  v_calls := array[
    'select public.github_rate_pause_get()',
    format('select public.users_claim_deletion(%L, 180)', c_b),
    format('select public.start_next_sprint(%L)', c_b),
    format('select private.lock_ticket_run(%L)', v_rows ->> 'b.ticket_runs')
  ];

  -- b. student B through the browser role: only B's rows, in both orders of the two runs
  for v_variant in 1..2 loop
    -- variant 1: A's run is the OLDER one (an unfiltered `order by created_at limit 1` would return A's); variant 2: B's run is older.
    update public.sprint_runs set created_at = case when user_id = c_a then now() - interval '3 days' else now() - interval '2 days' end where user_id in (c_a, c_b) and v_variant = 1;
    update public.sprint_runs set created_at = case when user_id = c_a then now() - interval '2 days' else now() - interval '3 days' end where user_id in (c_a, c_b) and v_variant = 2;

    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', c_b, 'role', 'authenticated')::text, true);
    if auth.uid() is distinct from c_b then raise exception 'smoke b%: auth.uid() is %, expected B', v_variant, auth.uid(); end if;

    foreach v_t in array client_tables loop
      v_col := case when v_t = 'users' then 'id' else 'user_id' end;
      execute format('select count(*) from public.%I', v_t) into v_n;
      if v_n <> (v_expect ->> v_t)::integer then raise exception 'smoke b%: B sees % rows of %, expected %', v_variant, v_n, v_t, v_expect ->> v_t; end if;
      execute format('select count(*) from public.%I where %I <> $1', v_t, v_col) using c_b into v_n;
      if v_n <> 0 then raise exception 'smoke b%: B sees % row(s) of %, owned by someone else', v_variant, v_n, v_t; end if;
      execute format('select count(*) from public.%I where id = $1', v_t) using (v_rows ->> ('a.' || v_t))::uuid into v_n;
      if v_n <> 0 then raise exception 'smoke b%: B reads A''s row of % by id', v_variant, v_t; end if;
      execute format('select count(*) from public.%I where id = $1', v_t) using (v_rows ->> ('b.' || v_t))::uuid into v_n;
      if v_n <> 1 then raise exception 'smoke b%: B does not see its own row of %', v_variant, v_t; end if;
    end loop;

    -- the exact shape of lib/projects/load-run.ts: no filter by user, order + limit 1 (`maybeSingle`): B's run, whichever is older
    select s.id into v_id from (
      select id, repo, repo_id, invite_status, invited_at, invite_checked_at from public.sprint_runs order by created_at asc limit 1
    ) s;
    if v_id is distinct from (v_rows ->> 'b.sprint_runs')::uuid then raise exception 'smoke b%: the loadRun query returned run % instead of B''s', v_variant, v_id; end if;
    -- the session / gate reads: the own profile row only, and not the other student's by id
    select count(*) into v_n from public.users where id = c_a;
    if v_n <> 0 then raise exception 'smoke b%: B reads the profile of A', v_variant; end if;

    -- B's own deleted note and the event of it are not visible (policies); the screens read with the secret key and filter the same way
    select count(*) into v_n from public.memories where id = (v_rows ->> 'b.memories_deleted')::uuid;
    if v_n <> 0 then raise exception 'smoke b%: B sees its deleted note', v_variant; end if;
    select count(*) into v_n from public.activity where id = (v_rows ->> 'b.activity_deleted')::uuid;
    if v_n <> 0 then raise exception 'smoke b%: B sees the event of its deleted note', v_variant; end if;
    execute 'reset role';
  end loop;

  -- c, e, f. writes, closed tables, functions: B through `authenticated` (v_role = 1) and `anon` (v_role = 2): every statement must fail with 42501
  for v_role in 1..2 loop
    if v_role = 1 then
      execute 'set local role authenticated';
      perform set_config('request.jwt.claims', json_build_object('sub', c_b, 'role', 'authenticated')::text, true);
    else
      execute 'set local role anon';
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    end if;
    foreach v_sql in array v_writes || v_reads || v_calls loop
      begin
        execute v_sql;
        raise exception 'smoke c: role % could run: %', case v_role when 1 then 'authenticated' else 'anon' end, v_sql;
      exception when insufficient_privilege then
        null; -- SQLSTATE 42501, the expected refusal (not "0 rows")
      end;
    end loop;
    if v_role = 2 then
      foreach v_t in array client_tables loop
        begin
          execute format('select count(*) from public.%I', v_t) into v_n;
          raise exception 'smoke e: anon could read %', v_t;
        exception when insufficient_privilege then
          null;
        end;
      end loop;
    end if;
    execute 'reset role';
  end loop;

  -- e. `authenticated` without a user (no sub, empty claims, no claims at all): auth.uid() is null, every table shows 0 rows
  for v_i in 1..3 loop
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', case v_i when 1 then '{"role":"authenticated"}' when 2 then '' else '{}' end, true);
    if auth.uid() is not null then raise exception 'smoke e: auth.uid() is not null without a sub'; end if;
    foreach v_t in array client_tables loop
      execute format('select count(*) from public.%I', v_t) into v_n;
      if v_n <> 0 then raise exception 'smoke e: % row(s) of % without a user (case %)', v_n, v_t, v_i; end if;
    end loop;
    execute 'reset role';
  end loop;
end;
$$;

-- 2. The catalog on the clean schema: no violations. The text of the query file goes into the psql variable `catalog` (`cat` runs in the
-- shell, from the repository root) and is used as the body of `create temp table ... as`.
\set catalog `cat supabase/queries/rl39_isolation_catalog.sql`
create temp table rl39_catalog_clean as :catalog

do $$
declare
  v_text text;
begin
  select string_agg(check_name || ': ' || object || ' (' || detail || ')', E'\n  ' order by check_name, object) into v_text from rl39_catalog_clean;
  if v_text is not null then raise exception E'smoke d: the catalog has violations:\n  %', v_text; end if;
end;
$$;

-- 3. A table, a sequence and functions created now (as the migrations do, role postgres) are closed to the client roles by default.
create table public.rl39_probe (id serial primary key, v text);
create function public.rl39_probe_fn() returns integer language sql as 'select 1';
create function private.rl39_probe_fn() returns integer language sql as 'select 1';

do $$
declare
  r text;
  v_n integer;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_any_column_privilege(r, 'public.rl39_probe', 'select,insert,update,references') or has_table_privilege(r, 'public.rl39_probe', 'delete,truncate,trigger') then
      raise exception 'smoke d: a new table is open to %', r;
    end if;
    if has_sequence_privilege(r, 'public.rl39_probe_id_seq', 'usage,select,update') then raise exception 'smoke d: a new sequence is open to %', r; end if;
    if has_function_privilege(r, 'public.rl39_probe_fn()', 'execute') or has_function_privilege(r, 'private.rl39_probe_fn()', 'execute') then
      raise exception 'smoke d: a new function is executable by %', r;
    end if;
  end loop;
  select count(*) into v_n from pg_proc p
    where p.oid in ('public.rl39_probe_fn()'::regprocedure, 'private.rl39_probe_fn()'::regprocedure)
      and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0));
  if v_n <> 0 then raise exception 'smoke d: a new function is executable by PUBLIC'; end if;
  -- and the browser role really cannot read the new table (42501, not 0 rows)
  execute 'set local role authenticated';
  begin
    execute 'select count(*) from public.rl39_probe';
    raise exception 'smoke d: authenticated read a new table';
  exception when insufficient_privilege then
    null;
  end;
  execute 'reset role';
end;
$$;

-- 4. The catalog can fail: the new table has no RLS (must be reported), then every kind of violation is planted and every check must fire.
create temp table rl39_catalog_probe as :catalog

do $$
begin
  if not exists (select 1 from rl39_catalog_probe where check_name = 'rls_off' and object = 'public.rl39_probe') then
    raise exception 'smoke d: the catalog did not report a table without RLS';
  end if;
  if exists (select 1 from rl39_catalog_probe where check_name <> 'rls_off') then
    raise exception 'smoke d: the catalog reported more than the table without RLS: %', (select string_agg(check_name || ' ' || object, '; ') from rl39_catalog_probe where check_name <> 'rls_off');
  end if;
end;
$$;

grant select, insert on public.rl39_probe to authenticated;                      -- authenticated_unexpected_table
grant select on public.rl39_probe to anon;                                       -- anon_privilege
grant usage on sequence public.rl39_probe_id_seq to anon;                        -- sequence_privilege
create policy rl39_probe_all on public.rl39_probe for all to public using (true); -- policy_name
alter policy standups_select_own on public.standups using ((select auth.uid()) is not null);  -- policy_qual (the old check by the substring auth.uid() would pass it)
alter policy chat_messages_select_own on public.chat_messages to public;                      -- policy_roles
drop policy ticket_blocks_select_own on public.ticket_blocks;
create policy ticket_blocks_select_own on public.ticket_blocks for all to authenticated using ((select auth.uid()) = user_id);  -- policy_cmd
drop policy users_select_own on public.users;
create policy users_select_own on public.users as restrictive for select to authenticated using ((select auth.uid()) = id);     -- policy_permissive
grant create on schema public to anon;                                           -- schema_public_create
drop policy memories_select_own on public.memories;                              -- policy_missing
revoke select on public.users from authenticated;                                -- authenticated_select_missing
grant insert on public.chat_messages to authenticated;                           -- authenticated_not_select_only
grant execute on function public.rl39_probe_fn() to authenticated;               -- function_execute_client
alter function private.rl39_probe_fn() security definer;                         -- function_security_definer
grant execute on function private.rl39_probe_fn() to public;                     -- function_execute_public
grant usage on schema private to authenticated;                                  -- schema_private_access
create view public.rl39_probe_view as select 1 as x;                             -- view_not_invoker
create materialized view public.rl39_probe_mv as select 1 as x;                  -- matview_or_foreign_table
alter default privileges for role postgres in schema public grant select on tables to anon;   -- default_acl_client
alter default privileges for role postgres grant execute on functions to public;              -- default_acl_functions_public

create temp table rl39_catalog_planted as :catalog

do $$
declare
  v_missing text;
begin
  select string_agg(c, ', ') into v_missing from unnest(array[
    'rls_off', 'view_not_invoker', 'matview_or_foreign_table', 'anon_privilege', 'authenticated_unexpected_table', 'authenticated_not_select_only',
    'authenticated_select_missing', 'sequence_privilege', 'policy_name', 'policy_cmd', 'policy_roles', 'policy_permissive', 'policy_qual',
    'policy_missing', 'function_security_definer', 'function_execute_client', 'function_execute_public', 'schema_private_access',
    'schema_public_create', 'default_acl_client', 'default_acl_functions_public'
  ]) c where not exists (select 1 from rl39_catalog_planted p where p.check_name = c);
  if v_missing is not null then raise exception 'smoke d: the catalog did not fire for: %', v_missing; end if;
  -- each branch of the policy check fires on ITS table, and only the planted ones do
  select string_agg(w, ', ') into v_missing from unnest(array[
    'policy_qual|standups.standups_select_own', 'policy_roles|chat_messages.chat_messages_select_own', 'policy_cmd|ticket_blocks.ticket_blocks_select_own',
    'policy_permissive|users.users_select_own', 'policy_missing|public.memories', 'policy_name|rl39_probe.rl39_probe_all'
  ]) w where not exists (select 1 from rl39_catalog_planted p where p.check_name || '|' || p.object = w);
  if v_missing is not null then raise exception 'smoke d: a policy check did not fire on its table: %', v_missing; end if;
  if exists (select 1 from rl39_catalog_planted where check_name like 'policy\_%' and object !~ '^(standups|chat_messages|ticket_blocks|users|public.memories|rl39_probe)') then
    raise exception 'smoke d: a policy check fired on a table that was not planted';
  end if;
end;
$$;

rollback;
