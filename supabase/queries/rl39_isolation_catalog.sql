-- RL-39: read-only check of the data isolation between students, by the catalog of the database it runs on.
-- READS ONLY: one select over pg_catalog / pg_policies and the has_*_privilege functions. No writes, no DDL, no `set role`, no
-- temporary objects. Safe to run on production in the SQL editor (or: psql "$DB_URL" -f supabase/queries/rl39_isolation_catalog.sql).
--
-- How to read the result: every returned row is a VIOLATION. No rows = good. The columns are
--   check_name  what was checked (list below)   object  the table / policy / function / schema   detail  what is wrong
--
-- The same query runs in CI (job `migrations`, supabase/tests/rl39_isolation_smoke.sql) against the local database built from the
-- migrations. CI checks the migrations, not production: run this file on the production database before the beta (RL-20) and after
-- every migration that adds a table, a policy, a function or a grant. Anything it returns on production but not in CI is a change
-- made outside the migrations (the dashboard, a manual grant) and must be reverted or explained.
--
-- The expected state is written out below on purpose: a new table with client access, or a new policy, is RED until this list is
-- changed together with the migration and the change is reviewed.
--   * Tables the browser role `authenticated` may SELECT (and nothing else): the 9 in `expected_tables`, each with the policy
--     `<table>_select_own` (for select, to authenticated, using auth.uid()). `anon` may touch nothing.
--   * Every table of schema public has row level security on; no views / materialized / foreign tables except security_invoker views.
--   * Functions of schemas public and private (extension members excluded): no `security definer`, no EXECUTE for anon,
--     authenticated or PUBLIC. Schema private: no USAGE / CREATE for anon, authenticated.
--   * Default privileges of role postgres (the role of the migrations): new tables, sequences and functions in public are closed to
--     anon / authenticated, and new functions are closed to PUBLIC.
--
--   * Tables and views of schema private are NOT listed one by one: they are closed by the missing USAGE on the schema (check
--     schema_private_access); a grant on an object there is harmless only as long as that holds.
--
-- check_name values: rls_off, view_not_invoker, matview_or_foreign_table, anon_privilege, authenticated_unexpected_table,
--   authenticated_not_select_only, authenticated_select_missing, sequence_privilege, policy_name, policy_cmd, policy_roles,
--   policy_permissive, policy_qual, policy_missing, function_security_definer, function_execute_client, function_execute_public,
--   schema_private_access, client_role_bypassrls, schema_public_create, default_acl_client, default_acl_functions_public.
with
-- `qual` is the text of the policy condition as Postgres prints it, with every white space removed and the schema prefix `public.` removed
-- (the layout of the text depends on the version of Postgres, and the prefix on the search_path of the session: the SQL editor of the
-- dashboard may print `public.activity.memory_id` where psql prints `activity.memory_id`; the words are the same). The condition of every table is the own row (auth.uid() = user_id; users: = id); memories also
-- hides deleted notes; activity also hides the events of notes the user cannot see (deleted ones).
expected_tables(name, qual) as (
  values
    ('users', '((SELECTauth.uid()ASuid)=id)'),
    ('sprint_runs', '((SELECTauth.uid()ASuid)=user_id)'),
    ('ticket_runs', '((SELECTauth.uid()ASuid)=user_id)'),
    ('reviews', '((SELECTauth.uid()ASuid)=user_id)'),
    ('standups', '((SELECTauth.uid()ASuid)=user_id)'),
    ('chat_messages', '((SELECTauth.uid()ASuid)=user_id)'),
    ('memories', '(((SELECTauth.uid()ASuid)=user_id)AND(deleted_atISNULL))'),
    ('activity', '(((SELECTauth.uid()ASuid)=user_id)AND((memory_idISNULL)OR(EXISTS(SELECT1FROMmemoriesmWHERE(m.id=activity.memory_id)))))'),
    ('ticket_blocks', '((SELECTauth.uid()ASuid)=user_id)')
),
clients(role_name) as (
  values ('anon'), ('authenticated')
),
rels as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.reloptions
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
),
funcs as (
  select p.oid, p.prosecdef, p.proacl, n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as signature
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
postgres_defaults as (
  select d.defaclnamespace, d.defaclobjtype, d.defaclacl
  from pg_default_acl d
  join pg_roles r on r.oid = d.defaclrole
  where r.rolname = 'postgres'
),
violations as (
  -- 1. row level security on for every table
  select 'rls_off' as check_name, 'public.' || relname as object, 'row level security is off' as detail
  from rels
  where relkind in ('r', 'p') and not relrowsecurity

  union all
  -- 2. no views that run with the owner's rights, no materialized views (no RLS), no foreign tables
  select 'view_not_invoker', 'public.' || relname, 'view without security_invoker: runs with the rights of its owner'
  from rels
  where relkind = 'v' and not (coalesce(reloptions, '{}'::text[]) && array['security_invoker=true', 'security_invoker=on'])
  union all
  select 'matview_or_foreign_table', 'public.' || relname, 'relkind ' || relkind::text || ': row level security does not apply'
  from rels
  where relkind in ('m', 'f')

  union all
  -- 3. anon: nothing at all, on tables or on columns
  select 'anon_privilege', 'public.' || relname, 'anon has a privilege'
  from rels
  where has_any_column_privilege('anon', oid, 'select,insert,update,references') or has_table_privilege('anon', oid, 'delete,truncate,trigger')

  union all
  -- 4. authenticated: only the expected tables
  select 'authenticated_unexpected_table', 'public.' || relname, 'authenticated has a privilege on a table that is not in the expected list'
  from rels
  where relname not in (select name from expected_tables)
    and (has_any_column_privilege('authenticated', oid, 'select,insert,update,references') or has_table_privilege('authenticated', oid, 'delete,truncate,trigger'))

  union all
  -- 5. authenticated on the expected tables: SELECT only (table level and column level)
  select 'authenticated_not_select_only', 'public.' || relname, 'authenticated has more than SELECT'
  from rels
  where relname in (select name from expected_tables)
    and (has_table_privilege('authenticated', oid, 'insert,update,delete,truncate,references,trigger')
         or has_any_column_privilege('authenticated', oid, 'insert,update,references'))

  union all
  -- 6. the expected tables exist and are readable by authenticated (the policies narrow the rows)
  select 'authenticated_select_missing', 'public.' || e.name, 'expected table is missing or authenticated cannot select it'
  from expected_tables e
  left join rels r on r.relname = e.name and r.relkind in ('r', 'p')
  where r.oid is null or not has_table_privilege('authenticated', r.oid, 'select')

  union all
  -- 7. sequences of public
  select 'sequence_privilege', 'public.' || c.relname || ' / ' || k.role_name, 'client role can use the sequence'
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join clients k
  where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege(k.role_name, c.oid, 'usage,select,update')

  union all
  -- 8. policies: exactly <table>_select_own, for select, to authenticated, permissive, with the exact condition of the table
  select 'policy_name', tablename || '.' || policyname, 'a policy that is not <expected table>_select_own'
  from pg_policies
  where schemaname = 'public' and (tablename not in (select name from expected_tables) or policyname <> tablename || '_select_own')
  union all
  select 'policy_cmd', p.tablename || '.' || p.policyname, 'cmd=' || p.cmd || ', expected SELECT'
  from pg_policies p join expected_tables e on e.name = p.tablename and p.policyname = e.name || '_select_own'
  where p.schemaname = 'public' and p.cmd <> 'SELECT'
  union all
  select 'policy_roles', p.tablename || '.' || p.policyname, 'roles=' || p.roles::text || ', expected {authenticated}'
  from pg_policies p join expected_tables e on e.name = p.tablename and p.policyname = e.name || '_select_own'
  where p.schemaname = 'public' and p.roles::text <> '{authenticated}'
  union all
  select 'policy_permissive', p.tablename || '.' || p.policyname, 'permissive=' || p.permissive || ', expected PERMISSIVE'
  from pg_policies p join expected_tables e on e.name = p.tablename and p.policyname = e.name || '_select_own'
  where p.schemaname = 'public' and p.permissive <> 'PERMISSIVE'
  union all
  select 'policy_qual', p.tablename || '.' || p.policyname, 'qual=' || coalesce(p.qual, '(none)')
  from pg_policies p join expected_tables e on e.name = p.tablename and p.policyname = e.name || '_select_own'
  where p.schemaname = 'public' and replace(regexp_replace(coalesce(p.qual, ''), '\s+', '', 'g'), 'public.', '') <> e.qual
  union all
  select 'policy_missing', 'public.' || e.name, 'policy ' || e.name || '_select_own is missing'
  from expected_tables e
  where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = e.name and p.policyname = e.name || '_select_own')

  union all
  -- 9. functions of public and private
  select 'function_security_definer', signature, 'security definer'
  from funcs
  where prosecdef
  union all
  select 'function_execute_client', signature || ' / ' || k.role_name, 'client role can execute the function'
  from funcs
  cross join clients k
  where has_function_privilege(k.role_name, oid, 'execute')
  union all
  select 'function_execute_public', signature, 'PUBLIC can execute the function (no explicit ACL, or PUBLIC in it)'
  from funcs
  where proacl is null or exists (select 1 from aclexplode(proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')

  union all
  -- 10. schema private is closed to the client roles
  select 'schema_private_access', 'private / ' || k.role_name, 'client role has USAGE or CREATE on schema private'
  from pg_namespace n
  cross join clients k
  where n.nspname = 'private' and has_schema_privilege(k.role_name, n.oid, 'usage,create')

  union all
  -- 10b. the client roles do not bypass RLS, and may not create objects in schema public
  select 'client_role_bypassrls', r.rolname, 'the role bypasses row level security (BYPASSRLS or superuser)'
  from pg_roles r
  where r.rolname in ('anon', 'authenticated') and (r.rolbypassrls or r.rolsuper)
  union all
  select 'schema_public_create', k.role_name, 'client role has CREATE on schema public'
  from clients k
  where has_schema_privilege(k.role_name, 'public', 'create')

  union all
  -- 11. default privileges of the migration role: what a NEW object of public gets
  select 'default_acl_client', 'postgres / public / objtype ' || d.defaclobjtype::text, 'default privileges grant to anon, authenticated or PUBLIC'
  from postgres_defaults d
  where d.defaclnamespace = 'public'::regnamespace
    and exists (select 1 from aclexplode(d.defaclacl) a left join pg_roles g on g.oid = a.grantee where a.grantee = 0 or g.rolname in ('anon', 'authenticated'))
  union all
  select 'default_acl_functions_public', 'postgres / any schema / functions', 'new functions would be executable by PUBLIC (the global default revoke is missing)'
  where not exists (
    select 1 from postgres_defaults d
    where d.defaclnamespace = 0 and d.defaclobjtype = 'f'
      and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)
  )
)
select check_name, object, detail
from violations
order by check_name, object;
