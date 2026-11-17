-- P3: GitHub event log, idempotent sprint start, Slotly seed.

-- Event log. Only the server (secret key / service_role) reads and writes it.
-- RLS on, no policies; anon and authenticated get nothing. Default privileges from
-- 20261117130000 already withhold new tables from anon/authenticated; the revoke is explicit anyway.
create table public.github_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id text not null unique,
  event text not null,
  action text,
  repo text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create index github_events_repo_idx on public.github_events(repo);

alter table public.github_events enable row level security;
revoke all on table public.github_events from anon, authenticated;
grant select, insert, update on table public.github_events to service_role;

-- One run per user and sprint: a repeated start returns the existing run.
alter table public.sprint_runs
  add constraint sprint_runs_user_id_sprint_id_key unique (user_id, sprint_id);

-- Repository identity. `repo` is the full name chosen when the run is reserved; `repo_id` is the GitHub
-- repository id, written when setup finishes (repo_id is null while setup is incomplete). Names are never
-- recomputed afterwards; the webhook matches by repo_id.
-- Sprint 2 reuses the same repository (a second row of the same user with the same repo and repo_id), so
-- neither column is unique on its own.
alter table public.sprint_runs add column repo_id bigint;
create index sprint_runs_repo_id_idx on public.sprint_runs(repo_id);
create index sprint_runs_repo_lower_idx on public.sprint_runs (lower(repo));

-- When the invitation was last sent, and when the platform last asked GitHub about it.
-- invited_at: no "expired" verdict right after an invite; invite_checked_at: throttles GitHub calls from /app.
alter table public.sprint_runs add column invited_at timestamptz;
alter table public.sprint_runs add column invite_checked_at timestamptz;

-- The invite can expire or be declined.
alter table public.sprint_runs drop constraint sprint_runs_invite_status_check;
alter table public.sprint_runs
  add constraint sprint_runs_invite_status_check check (invite_status in ('pending', 'accepted', 'expired'));

-- One repository belongs to one user: a row may not use a repo / repo_id that another user's row already uses.
-- A transaction-level advisory lock per repository serialises concurrent reservations of the same name.
-- Raised as unique_violation (23505) so the server can pick another name. The trigger function is only
-- fired by the table, so it needs no EXECUTE grant for API roles (see 20261117130000).
create function public.sprint_runs_enforce_repo_owner() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.repo is not null then
    perform pg_advisory_xact_lock(hashtext('repo:' || lower(new.repo)));
    if exists (
      select 1 from public.sprint_runs r
      where lower(r.repo) = lower(new.repo) and r.user_id <> new.user_id
    ) then
      raise exception 'repository % belongs to another user', new.repo using errcode = 'unique_violation';
    end if;
  end if;
  if new.repo_id is not null then
    perform pg_advisory_xact_lock(hashtext('repo_id:' || new.repo_id::text));
    if exists (
      select 1 from public.sprint_runs r
      where r.repo_id = new.repo_id and r.user_id <> new.user_id
    ) then
      raise exception 'repository id % belongs to another user', new.repo_id using errcode = 'unique_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger sprint_runs_repo_owner
  before insert or update of repo, repo_id, user_id on public.sprint_runs
  for each row execute function public.sprint_runs_enforce_repo_owner();

-- Seed: project Slotly and sprint 1. Fields follow "План MVP" (name, stack, sprint order and title).
-- template_repo is the P1 check template until the real Slotly template exists (week 3).
-- sprints.goal is a DRAFT text approved by the owner; the final wording comes with the Slotly spec next week.
insert into public.projects (id, name, stack, template_repo)
values ('00000000-0000-4000-8000-000000000001', 'Slotly', 'Next.js + TypeScript + SQLite', 'slotly-template-p1')
on conflict (id) do nothing;

insert into public.sprints (id, project_id, position, goal)
values ('00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001', 1, 'A client can pick a free slot and book it, and no two clients can book the same one.')
on conflict (id) do nothing;
