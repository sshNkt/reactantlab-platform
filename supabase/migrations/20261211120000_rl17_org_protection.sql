-- RL-17 (PR 1 of 3): record of the workflows that are not ours (incidents), and the marks that PR 2 and PR 3 will use.
-- Kind of migration: ONLY ADDS (a table, three columns, two functions); compatible with the old code. The owner applies it BEFORE the PR is merged
-- (until then the new webhook step and the cron step log a database code and go on; nothing else depends on it).
-- Style as in 20261208120000 / 20261209120000: RLS on, no policies, revoke from the API roles, grants only for service_role,
-- security invoker, empty search_path.
--
-- What the table holds (audit S3): ids, the workflow path (cut), the event name and times. NO payload, NO login, NO repository name:
-- the login and the links are read at the moment the owner is notified, from users / sprint_runs.
-- user_id cascades (owner decision 7b): the record does not outlive the account, and an account deletion never fails because of it.
--
-- Documentation of the techniques used below:
--   CREATE TABLE / CHECK / UNIQUE / FOREIGN KEY ... ON DELETE CASCADE  https://www.postgresql.org/docs/current/ddl-constraints.html
--   GRANT / REVOKE                                                     https://www.postgresql.org/docs/current/sql-grant.html
--   CREATE FUNCTION (SECURITY INVOKER, SET search_path)                https://www.postgresql.org/docs/current/sql-createfunction.html
--   INSERT ... ON CONFLICT DO NOTHING ... RETURNING                    https://www.postgresql.org/docs/current/sql-insert.html
--   Advisory locks (pg_advisory_xact_lock)                             https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS
--   Row level security                                                 https://supabase.com/docs/guides/database/postgres/row-level-security
--   Supabase: database functions called with rpc()                     https://supabase.com/docs/guides/database/functions

-- 1. Incidents: a workflow run in a student's repository that is not the grade workflow.
--   kind          : 'foreign_workflow' = another workflow file; 'github_run' = a run made by GitHub itself (path starts with `dynamic/`:
--                   Dependabot, Pages, CodeQL), only a notice; 'modified_grade' = grade.yml differs from main (PR 2 writes it).
--   by_student    : true only when the run is from the student's own repository (head_repository.id = repo_id) AND was started by the
--                   student (actor.id = users.github_id). Only recorded in PR 1; PR 2 will use it to decide on the access.
--   notified_at   : the owner was told (Telegram). suppressed_at: no message is wanted (a second `github_run` of the repository within a day);
--                   the cron skips such rows. revoked_at: reserved for PR 2 (access taken away), not filled in PR 1.
--   path          : cut to 200 characters by the check; blanked after the retention term (function below).
create table public.repo_incidents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  repo_id bigint not null,
  run_id bigint not null,
  path text,
  event text,
  kind text not null,
  by_student boolean not null default false,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  suppressed_at timestamptz,
  revoked_at timestamptz,
  constraint repo_incidents_repo_run_key unique (repo_id, run_id),
  constraint repo_incidents_kind_check check (kind in ('foreign_workflow', 'github_run', 'modified_grade')),
  constraint repo_incidents_path_length check (path is null or char_length(path) <= 200),
  constraint repo_incidents_event_length check (event is null or char_length(event) <= 40)
);

-- The cron looks for unsent notices; user_id is used by the cascade of an account deletion.
create index repo_incidents_unsent_idx on public.repo_incidents (created_at) where notified_at is null and suppressed_at is null;
create index repo_incidents_user_idx on public.repo_incidents (user_id);
create index repo_incidents_repo_kind_idx on public.repo_incidents (repo_id, kind, created_at);

alter table public.repo_incidents enable row level security;
-- No policies: the API roles see nothing.
revoke all on table public.repo_incidents from public, anon, authenticated;
grant select, insert, update, delete on table public.repo_incidents to service_role;

-- 2. Marks of PR 2 (access taken away) and PR 3 (archive). Added now so that those PRs need no migration. Not used by the code of PR 1.
alter table public.sprint_runs add column access_revoked_at timestamptz;
alter table public.sprint_runs add column archived_at timestamptz;
alter table public.sprint_runs add column unarchived_at timestamptz;

-- 3. Records one incident in one transaction. A repeated run (the same repo_id and run_id: `requested` and `completed`, a redelivery)
-- inserts nothing and answers created = false. A `github_run` is `suppressed` when the same repository already has another `github_run`
-- of the last 24 hours (not suppressed itself): at most one message per repository per day. The advisory lock orders two parallel calls
-- of one repository. Returns {"created": bool, "id": uuid|null, "suppressed": bool}.
create function public.repo_incident_record(
  p_user_id uuid,
  p_repo_id bigint,
  p_run_id bigint,
  p_path text,
  p_event text,
  p_kind text,
  p_by_student boolean
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_suppressed boolean := false;
begin
  if p_user_id is null or p_repo_id is null or p_run_id is null or p_kind is null then
    raise exception 'repo_incident_record: user, repository, run and kind are required';
  end if;
  perform pg_advisory_xact_lock(hashtext('repo_incident:' || p_repo_id::text));
  insert into public.repo_incidents (user_id, repo_id, run_id, path, event, kind, by_student)
  values (p_user_id, p_repo_id, p_run_id, left(p_path, 200), left(p_event, 40), p_kind, coalesce(p_by_student, false))
  on conflict (repo_id, run_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('created', false, 'id', null, 'suppressed', false);
  end if;
  if p_kind = 'github_run' and exists (
    select 1 from public.repo_incidents i
    where i.repo_id = p_repo_id and i.kind = 'github_run' and i.id <> v_id
      and i.suppressed_at is null and i.created_at > now() - interval '24 hours'
  ) then
    update public.repo_incidents set suppressed_at = now() where id = v_id;
    v_suppressed := true;
  end if;
  return jsonb_build_object('created', true, 'id', v_id, 'suppressed', v_suppressed);
end;
$$;

-- 4. Retention (as RL-41 does for github_events): the only free text of a row, the path, is blanked after the term; the row stays.
-- Blanks at most p_limit rows older than p_older_than_days days, oldest first. Returns the number of rows changed.
create function public.repo_incidents_redact_expired(p_older_than_days integer, p_limit integer) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_older_than_days is null or p_older_than_days < 1 then
    raise exception 'p_older_than_days must be at least 1';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 10000 then
    raise exception 'p_limit must be between 1 and 10000';
  end if;
  with doomed as (
    select i.id
    from public.repo_incidents i
    where i.path is not null
      and i.created_at < now() - make_interval(days => p_older_than_days)
    order by i.created_at
    limit p_limit
  )
  update public.repo_incidents t
  set path = null
  from doomed
  where t.id = doomed.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.repo_incident_record(uuid, bigint, bigint, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.repo_incidents_redact_expired(integer, integer) from public, anon, authenticated;
grant execute on function public.repo_incident_record(uuid, bigint, bigint, text, text, text, boolean) to service_role;
grant execute on function public.repo_incidents_redact_expired(integer, integer) to service_role;
