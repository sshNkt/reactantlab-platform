-- RL-13a: retro feedback and the start of sprint 2.
--
-- 1. sprints.title: the sprint name shown on Home and in the retro. Source of truth: "Контент тикетов.md" (section "Спринты").
-- 2. retro_feedback: the answers of the retro form. Only the platform owner reads them (the table has no grants for anon/authenticated
--    and no policies; the server writes with the secret key).
-- 3. public.start_next_sprint: creates the sprint run of the next sprint in the same repository.

-- 1. Sprint titles

alter table public.sprints add column title text;
update public.sprints set title = 'First booking, end to end' where id = '00000000-0000-4000-8000-000000000011';
update public.sprints set title = 'Clients manage their bookings' where id = '00000000-0000-4000-8000-000000000012';
-- Any other sprint row (none exists today) falls back to its position so that "not null" cannot fail the migration.
update public.sprints set title = 'Sprint ' || position::text where title is null;
alter table public.sprints alter column title set not null;
comment on column public.sprints.title is 'Sprint name. Source of truth: "Контент тикетов.md" (Obsidian), section "Спринты".';

-- 2. Retro feedback

create table public.retro_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  sprint_run_id uuid not null unique references public.sprint_runs(id) on delete cascade,
  useful text check (useful is null or char_length(useful) <= 2000),
  stuck text check (stuck is null or char_length(stuck) <= 2000),
  -- Share of the code the AI assistant wrote, stored as the lower and upper bound: '0-25', '25-50', '50-75', '75-100'.
  ai_share text check (ai_share is null or ai_share in ('0-25', '25-50', '50-75', '75-100')),
  learned text check (learned is null or char_length(learned) <= 2000),
  -- true: the student skipped the form (all answers are null).
  skipped boolean not null,
  created_at timestamptz not null default now(),
  constraint retro_feedback_skipped_empty check (
    not skipped or (useful is null and stuck is null and ai_share is null and learned is null)
  )
);
create index retro_feedback_user_id_idx on public.retro_feedback(user_id);

alter table public.retro_feedback enable row level security;
-- No policies and no grants for anon/authenticated: the answers are visible to the platform owner only.
revoke all on table public.retro_feedback from anon, authenticated;
grant select, insert on table public.retro_feedback to service_role;

-- 3. Start of the next sprint
--
-- Same style as the ticket_* functions: security invoker (runs with the rights of service_role), empty search_path, input check before
-- any lock, execute only for service_role, answer is a jsonb object:
--   {ok: true, created: boolean, sprint_run_id}   created = false: the next sprint run already existed (a repeat call is a no-op).
--   {ok: false, reason}   reason: no_run (the user has no run with a repository) | not_completed (no finished sprint) | last_sprint |
--   no_feedback (the finished sprint has no retro_feedback row yet: the student must Send or Skip first, owner decision 25.11.2026).
-- The base is the LAST FINISHED run of the user (highest sprint position with completed_at set), so a repeat call after the next run
-- was created still finds it. Locks: the user's runs (FOR NO KEY UPDATE, in id order), so two clicks are serialised.
-- The new run copies repo, repo_id, invite_status and invited_at; current_day = 1. The trigger sprint_runs_repo_owner passes: same user.

create function public.start_next_sprint(p_user_id uuid) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run public.sprint_runs;
  v_project_id uuid;
  v_position integer;
  v_next_id uuid;
  v_new_id uuid;
begin
  if p_user_id is null then
    raise exception 'start_next_sprint: bad input';
  end if;
  perform 1 from public.sprint_runs where user_id = p_user_id and repo_id is not null order by id for no key update;

  select sr.* into v_run
  from public.sprint_runs sr join public.sprints s on s.id = sr.sprint_id
  where sr.user_id = p_user_id and sr.repo_id is not null and sr.completed_at is not null
  order by s.position desc
  limit 1;
  if not found then
    if exists (select 1 from public.sprint_runs where user_id = p_user_id and repo_id is not null) then
      return jsonb_build_object('ok', false, 'reason', 'not_completed');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'no_run');
  end if;
  select project_id, position into v_project_id, v_position from public.sprints where id = v_run.sprint_id;

  select id into v_next_id from public.sprints where project_id = v_project_id and position = v_position + 1;
  if v_next_id is null then
    return jsonb_build_object('ok', false, 'reason', 'last_sprint');
  end if;
  if not exists (select 1 from public.retro_feedback where sprint_run_id = v_run.id) then
    return jsonb_build_object('ok', false, 'reason', 'no_feedback');
  end if;

  insert into public.sprint_runs (user_id, sprint_id, repo, repo_id, invite_status, invited_at, current_day)
  values (p_user_id, v_next_id, v_run.repo, v_run.repo_id, v_run.invite_status, v_run.invited_at, 1)
  on conflict (user_id, sprint_id) do nothing
  returning id into v_new_id;
  if v_new_id is not null then
    return jsonb_build_object('ok', true, 'created', true, 'sprint_run_id', v_new_id);
  end if;
  select id into v_new_id from public.sprint_runs where user_id = p_user_id and sprint_id = v_next_id;
  return jsonb_build_object('ok', true, 'created', false, 'sprint_run_id', v_new_id);
end;
$$;

revoke all on function public.start_next_sprint(uuid) from public, anon, authenticated;
grant execute on function public.start_next_sprint(uuid) to service_role;
