-- Future objects in public must not be reachable by the API roles unless a migration grants access explicitly.
-- Default privileges are bound to the creating role; migrations run as postgres.
-- Tables and sequences: no default grants to anon/authenticated.
-- Functions: Postgres grants EXECUTE on new functions to PUBLIC by default (a global default), and anon/authenticated
-- inherit PUBLIC. Per-schema "in schema" rules cannot revoke a globally granted privilege, so the PUBLIC revoke
-- below is deliberately global: it applies to all functions that role postgres creates in any schema, including
-- functions of extensions created later by postgres. Every new function the API must call needs an explicit
-- "grant execute ... to authenticated" (or service_role). service_role keeps EXECUTE through Supabase's explicit
-- default privileges for schema public (not through PUBLIC).
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;
