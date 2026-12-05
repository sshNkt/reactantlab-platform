-- RL-18: beta access list, the time access was opened, the funnel view.
-- Kind of migration: ONLY ADDS (a table, a column, a trigger, new functions, a view); old code works with it. The owner applies it BEFORE the merge of the
-- PR (the new sign-in code calls public.beta_claim_signup).
-- Style as in 20261206120000 / 20261117130000: security invoker, empty search_path, execute only for service_role (or nobody).
-- The repository is public: no real logins, nicknames or links here. The list of invitees is never in a migration; the owner adds it with
-- private.beta_add_invitee (see docs/ops/funnel.md).
--
-- Documentation of the techniques used below:
--   CREATE TABLE / CHECK / UNIQUE / FOREIGN KEY ... ON DELETE CASCADE  https://www.postgresql.org/docs/current/ddl-constraints.html
--   GRANT / REVOKE                                                     https://www.postgresql.org/docs/current/sql-grant.html
--   CREATE FUNCTION (SECURITY INVOKER, SET search_path)                https://www.postgresql.org/docs/current/sql-createfunction.html
--   CREATE TRIGGER (BEFORE INSERT OR UPDATE OF column)                 https://www.postgresql.org/docs/current/sql-createtrigger.html
--   INSERT ... ON CONFLICT DO NOTHING ... RETURNING                    https://www.postgresql.org/docs/current/sql-insert.html
--   UPDATE under READ COMMITTED (a concurrent row is re-checked)       https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED
--   CREATE VIEW ... WITH (security_invoker = true)                     https://www.postgresql.org/docs/current/sql-createview.html
--   Supabase: RLS and views (security_invoker)                         https://supabase.com/docs/guides/database/postgres/row-level-security#views
--   Supabase: database functions called with rpc()                     https://supabase.com/docs/guides/database/functions
--   Supabase: exposed schemas (private is not exposed)                 https://supabase.com/docs/guides/api/using-custom-schemas
--   Row level security                                                 https://supabase.com/docs/guides/database/postgres/row-level-security

-- The schema exists since 20261119120000; repeated here so the file does not depend on the order of reading.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- 1. The list of invited testers. One row per GitHub login (lower case). The server reads and changes it only through
-- public.beta_claim_signup; the owner works with it in the SQL editor.
--   wave       : 1 = invitations of 11 January 2027, 2 = of 18 January 2027 (a number, so queries can filter and order).
--   contact    : Telegram nickname of the tester. PERSONAL DATA: never logged, never in the feed, read by the owner only.
--   used_at/by : set together when the row is taken by a sign-in (or by the owner for a tester who signed in first).
-- used_by cascades: the row (login and contact) disappears with the account (RL-16), and the next sign-in is `waiting`.
create table public.beta_access (
  id uuid primary key default gen_random_uuid(),
  github_login text not null,
  wave integer not null,
  note text,
  contact text,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  used_by uuid references public.users(id) on delete cascade,
  constraint beta_access_github_login_key unique (github_login),
  constraint beta_access_login_format check (github_login ~ '^[a-z0-9][a-z0-9-]{0,38}$'),
  constraint beta_access_wave_positive check (wave > 0),
  constraint beta_access_used_together check ((used_at is null) = (used_by is null)),
  constraint beta_access_contact_length check (contact is null or char_length(contact) <= 100),
  constraint beta_access_note_length check (note is null or char_length(note) <= 500)
);
-- One live user takes at most one row: the funnel view joins on used_by and must give one row per student.
create unique index beta_access_used_by_key on public.beta_access (used_by) where used_by is not null;

alter table public.beta_access enable row level security;
-- No policies: the API roles see nothing. Explicit revoke because the table holds personal data.
revoke all on table public.beta_access from public, anon, authenticated;
grant select, insert, update, delete on table public.beta_access to service_role;

-- 2. The time access was opened for the first time. Existing `active` users are NOT filled (nobody knows when they were opened).
alter table public.users add column access_opened_at timestamptz;

-- Sets the time when a user becomes `active` and the field is still empty: on insert as `active`, or on update when the status changes
-- from something else to `active` (a repeated `active` -> `waiting` -> `active` keeps the first time; an `update` that leaves `active`
-- as it is does not fill the field of a user that was active before this migration).
-- The trigger works for every writer, including a manual update in the SQL editor.
create function private.users_set_access_opened_at() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.access_status = 'active'
     and new.access_opened_at is null
     and (tg_op = 'INSERT' or old.access_status is distinct from 'active') then
    new.access_opened_at := now();
  end if;
  return new;
end;
$$;
revoke all on function private.users_set_access_opened_at() from public, anon, authenticated;

create trigger users_access_opened_at
  before insert or update of access_status on public.users
  for each row execute function private.users_set_access_opened_at();

-- 3. Sign-in of a NEW user, in one transaction (called by the server with rpc; EXECUTE only for service_role).
--   a) the user row is inserted with `on conflict do nothing` (a repeated or parallel call inserts nothing);
--   b) only if THIS call inserted the row: the invitation of the login is taken (`used_at is null`; the update takes the row lock,
--      a parallel call re-checks the row after the first commit and finds it used);
--   c) only if the invitation was taken: access_status = 'active' (the trigger writes access_opened_at).
-- The status of an existing user is never touched. Returns {"created": bool, "access_status": "active"|"waiting"|null}.
-- The login is lower-cased here; the stored profile login keeps its case.
create function public.beta_claim_signup(
  p_id uuid,
  p_github_id bigint,
  p_login text,
  p_email text,
  p_avatar_url text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_invite uuid;
  v_status text := 'waiting';
begin
  if p_id is null or p_github_id is null or p_login is null or btrim(p_login) = '' then
    raise exception 'beta_claim_signup: id, github id and login are required';
  end if;

  insert into public.users (id, github_id, github_login, email, avatar_url, updated_at)
  values (p_id, p_github_id, p_login, p_email, p_avatar_url, now())
  on conflict do nothing
  returning id into v_id;
  if v_id is null then
    -- Nothing inserted: fine only if the row of THIS id exists (a repeated or parallel call). A conflict on github_id with another id
    -- leaves no row for p_id: that is a failure, not "already there" (the server answers `failed`).
    if not exists (select 1 from public.users where id = p_id) then
      raise exception 'beta_claim_signup: github id already belongs to another user';
    end if;
    return jsonb_build_object('created', false, 'access_status', null);
  end if;

  update public.beta_access
  set used_at = now(), used_by = v_id
  where github_login = lower(p_login) and used_at is null
  returning id into v_invite;
  if v_invite is not null then
    update public.users set access_status = 'active' where id = v_id;
    v_status := 'active';
  end if;
  return jsonb_build_object('created', true, 'access_status', v_status);
end;
$$;

-- 4. For the owner (SQL editor, role postgres; nobody else has EXECUTE): add an invited tester.
-- The login is trimmed and lower-cased; the table check refuses a wrong format (for example a leading "@"), a second row of the
-- same login fails on the unique key (use private.beta_reinvite for a used row).
-- If the tester has signed in already (exactly one live user with this login, no deletion mark): a `waiting` user is opened at once and
-- the row is marked as used by that user; an `active` one only gets the mark (so the wave is known). More than one match: nothing is
-- opened, the owner decides by hand. A user who already holds another used row (signed in as login A, renamed to B) is opened if
-- `waiting` but the new row is NOT attached to him (one row per user, unique index): it is deleted again (not left free) and the answer has
-- attached = false and reason = 'user_already_has_invitation'.
-- Returns {"login", "matching_users", "opened", "attached", "reason"} (reason is null unless the row was not attached for that cause).
create function private.beta_add_invitee(
  p_login text,
  p_wave integer,
  p_contact text default null,
  p_note text default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_invite uuid;
  v_ids uuid[];
  v_user uuid;
  v_opened boolean := false;
  v_attached boolean := false;
  v_reason text;
begin
  insert into public.beta_access (github_login, wave, contact, note)
  values (v_login, p_wave, nullif(btrim(p_contact), ''), nullif(btrim(p_note), ''))
  returning id into v_invite;

  select array_agg(id) into v_ids
  from public.users
  where lower(github_login) = v_login and deletion_started_at is null;

  if cardinality(v_ids) = 1 then
    v_user := v_ids[1];
    update public.users
    set access_status = 'active'
    where id = v_user and access_status = 'waiting' and deletion_started_at is null;
    v_opened := found;
    if exists (select 1 from public.beta_access where used_by = v_user) then
      -- the new row must not stay free: a free row would open this login for a later sign-in after the account is deleted (RL-16: waiting)
      delete from public.beta_access where id = v_invite;
      v_reason := 'user_already_has_invitation';
    else
      update public.beta_access set used_at = now(), used_by = v_user where id = v_invite;
      v_attached := true;
    end if;
  end if;
  return jsonb_build_object(
    'login', v_login,
    'matching_users', coalesce(cardinality(v_ids), 0),
    'opened', v_opened,
    'attached', v_attached,
    'reason', v_reason
  );
end;
$$;

-- For the owner: make a used row free again (used_at, used_by = null). Returns the number of rows changed (0 or 1).
-- It does not touch the user: a user who exists keeps the status he has (to open him, use private.beta_add_invitee for a new login or
-- `update public.users set access_status = 'active'`). It matters for a login whose account row is not the one that took the invitation.
create function private.beta_reinvite(p_login text) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.beta_access
  set used_at = null, used_by = null
  where github_login = lower(btrim(coalesce(p_login, ''))) and used_at is not null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.beta_claim_signup(uuid, bigint, text, text, text) from public, anon, authenticated;
revoke all on function private.beta_add_invitee(text, integer, text, text) from public, anon, authenticated;
revoke all on function private.beta_reinvite(text) from public, anon, authenticated;
grant execute on function public.beta_claim_signup(uuid, bigint, text, text, text) to service_role;

-- 5. The funnel, one row per student (private schema: not served by the API). Queries are in docs/ops/funnel.md.
-- Times of sprint 1 (sprints.position = 1); a sprint counts as started only when its repository exists (repo_id is not null).
--   s1_joined_at              : first feed row `joined` (the invitation was seen as accepted; empty when the answer was "already a member")
--   s1_first_ticket_pushed_at : ticket_runs.branch_pushed_at of the FIRST ticket (lowest position) of the sprint
--   s1_pushed_at              : the earliest branch_pushed_at of any ticket of the sprint. Used for the funnel step and for the median
--                               "sign-in -> first push" (the student's first push, whichever ticket it was). Tickets open one after another,
--                               so the two columns normally agree; they differ only if a later ticket was pushed first.
--   s1_pr_opened_at           : first `pr_opened` (the student's PR; Kai's PR is `kai_pr_opened`, not counted)
--   s1_green_tests_at         : first `tests_result` that passed: params.status = 'passed', or no status key (ticket_apply_merged_run writes
--                               that row without a status, 20261119120000:427-430, and only for a passed report)
--   s1_merged_at              : earliest ticket_runs.merged_at (GitHub's time, not the platform's)
-- Steps 3, 5, 6 (joined, PR, tests) are the time the platform noticed the event.
-- wave comes from beta_access.used_by (the login may change). deletion_started_at lets queries drop accounts being deleted.
-- security_invoker: the view reads the tables with the rights of the caller (the owner in the SQL editor), not the rights of its creator.
create view private.funnel_users with (security_invoker = true) as
select
  u.id as user_id,
  u.github_login,
  b.wave,
  u.deletion_started_at,
  u.created_at as signed_in_at,
  u.access_opened_at,
  r1.created_at as s1_started_at,
  j.at as s1_joined_at,
  t1.branch_pushed_at as s1_first_ticket_pushed_at,
  p.at as s1_pushed_at,
  pr.at as s1_pr_opened_at,
  g.at as s1_green_tests_at,
  m.at as s1_merged_at,
  r1.completed_at as s1_completed_at,
  r2.created_at as s2_started_at,
  r2.completed_at as s2_completed_at
from public.users u
left join public.beta_access b on b.used_by = u.id
left join lateral (
  select sr.id, sr.created_at, sr.completed_at
  from public.sprint_runs sr
  join public.sprints s on s.id = sr.sprint_id
  where sr.user_id = u.id and s.position = 1 and sr.repo_id is not null
  order by sr.created_at
  limit 1
) r1 on true
left join lateral (
  select sr.created_at, sr.completed_at
  from public.sprint_runs sr
  join public.sprints s on s.id = sr.sprint_id
  where sr.user_id = u.id and s.position = 2 and sr.repo_id is not null
  order by sr.created_at
  limit 1
) r2 on true
left join lateral (
  select min(a.created_at) as at from public.activity a where a.sprint_run_id = r1.id and a.kind = 'joined'
) j on true
left join lateral (
  select tr.branch_pushed_at
  from public.ticket_runs tr
  join public.tickets t on t.id = tr.ticket_id
  where tr.sprint_run_id = r1.id
  order by t.position
  limit 1
) t1 on true
left join lateral (
  select min(tr.branch_pushed_at) as at from public.ticket_runs tr where tr.sprint_run_id = r1.id
) p on true
left join lateral (
  select min(a.created_at) as at from public.activity a where a.sprint_run_id = r1.id and a.kind = 'pr_opened'
) pr on true
left join lateral (
  select min(a.created_at) as at
  from public.activity a
  where a.sprint_run_id = r1.id
    and a.kind = 'tests_result'
    and (a.params ->> 'status' = 'passed' or not (a.params ? 'status'))
) g on true
left join lateral (
  select min(tr.merged_at) as at from public.ticket_runs tr where tr.sprint_run_id = r1.id
) m on true;

revoke all on table private.funnel_users from public, anon, authenticated;
