-- ReactantLab init: 11 tables, RLS on all, writes only from the server (secret key).
-- Event logs (GitHub events, AI calls) are a separate migration.

-- Content (read only via the secret key on the server)

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  stack text not null,
  template_repo text not null,
  created_at timestamptz not null default now()
);

create table public.sprints (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  position integer not null,
  goal text not null,
  created_at timestamptz not null default now()
);
create index sprints_project_id_idx on public.sprints(project_id);

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  sprint_id uuid not null references public.sprints(id) on delete cascade,
  code text not null unique,
  type text not null,
  description text not null,
  acceptance_criteria jsonb not null default '[]'::jsonb,
  branch_name text not null,
  test_suite jsonb not null default '[]'::jsonb,
  standup_skeleton jsonb not null default '{}'::jsonb,
  review_notes text,
  created_at timestamptz not null default now()
);
create index tickets_sprint_id_idx on public.tickets(sprint_id);

create table public.personas (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  role text not null,
  voice text not null,
  created_at timestamptz not null default now()
);

-- Progress

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  github_id bigint not null unique,
  github_login text not null,
  email text,
  avatar_url text,
  access_status text not null default 'waiting' check (access_status in ('active', 'waiting')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.sprint_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  sprint_id uuid not null references public.sprints(id) on delete cascade,
  repo text,
  invite_status text not null default 'pending' check (invite_status in ('pending', 'accepted')),
  current_day integer not null default 1,
  created_at timestamptz not null default now()
);
create index sprint_runs_user_id_idx on public.sprint_runs(user_id);
create index sprint_runs_sprint_id_idx on public.sprint_runs(sprint_id);

create table public.ticket_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  sprint_run_id uuid not null references public.sprint_runs(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'in_review', 'done')),
  pr_number integer,
  tests_result jsonb,
  review_result jsonb,
  attempts integer not null default 0,
  started_at timestamptz,
  merged_at timestamptz,
  created_at timestamptz not null default now()
);
create index ticket_runs_user_id_idx on public.ticket_runs(user_id);
create index ticket_runs_sprint_run_id_idx on public.ticket_runs(sprint_run_id);
create index ticket_runs_ticket_id_idx on public.ticket_runs(ticket_id);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  ticket_run_id uuid not null references public.ticket_runs(id) on delete cascade,
  comment text not null,
  rubric_scores jsonb not null default '{}'::jsonb,
  verdict text not null check (verdict in ('approve', 'changes_requested')),
  block_reason text check (block_reason in ('tests_failed', 'tests_or_ci_modified', 'secret_in_code', 'diff_outside_ticket')),
  created_at timestamptz not null default now(),
  constraint reviews_block_reason_only_when_changes_requested
    check (verdict = 'changes_requested' or block_reason is null)
);
create index reviews_user_id_idx on public.reviews(user_id);
create index reviews_ticket_run_id_idx on public.reviews(ticket_run_id);

create table public.standups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  ticket_run_id uuid not null references public.ticket_runs(id) on delete cascade,
  lines jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index standups_user_id_idx on public.standups(user_id);
create index standups_ticket_run_id_idx on public.standups(ticket_run_id);

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  ticket_run_id uuid not null references public.ticket_runs(id) on delete cascade,
  role text not null check (role in ('user', 'kai')),
  content text not null,
  created_at timestamptz not null default now()
);
create index chat_messages_user_id_idx on public.chat_messages(user_id);
create index chat_messages_ticket_run_id_idx on public.chat_messages(ticket_run_id);

create table public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  persona_id uuid not null references public.personas(id) on delete cascade,
  note text not null,
  source text not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index memories_user_id_idx on public.memories(user_id);
create index memories_persona_id_idx on public.memories(persona_id);

-- Row level security: https://supabase.com/docs/guides/database/postgres/row-level-security

alter table public.projects enable row level security;
alter table public.sprints enable row level security;
alter table public.tickets enable row level security;
alter table public.personas enable row level security;
alter table public.users enable row level security;
alter table public.sprint_runs enable row level security;
alter table public.ticket_runs enable row level security;
alter table public.reviews enable row level security;
alter table public.standups enable row level security;
alter table public.chat_messages enable row level security;
alter table public.memories enable row level security;

-- Privileges: anon reads nothing; authenticated can only select (and only via the policies below).
revoke all on table
  public.projects, public.sprints, public.tickets, public.personas,
  public.users, public.sprint_runs, public.ticket_runs, public.reviews,
  public.standups, public.chat_messages, public.memories
from anon, authenticated;

grant select on table
  public.users, public.sprint_runs, public.ticket_runs, public.reviews,
  public.standups, public.chat_messages, public.memories
to authenticated;

-- Content tables (projects, sprints, tickets, personas): RLS on, no policies.
-- Access only from the server with the secret key.

create policy "users_select_own" on public.users
  for select to authenticated
  using ((select auth.uid()) = id);

create policy "sprint_runs_select_own" on public.sprint_runs
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "ticket_runs_select_own" on public.ticket_runs
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "reviews_select_own" on public.reviews
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "standups_select_own" on public.standups
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "chat_messages_select_own" on public.chat_messages
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "memories_select_own" on public.memories
  for select to authenticated
  using ((select auth.uid()) = user_id and deleted_at is null);
