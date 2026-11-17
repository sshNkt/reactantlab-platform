-- P6: live ticket loop. Ticket content (title, position, seed of sprint 1), ticket run steps and statuses,
-- sprint run completion and reconcile throttle, activity feed.
-- Every text in the seed starts with "[mock]": temporary, replaced by the real ticket texts (week 2) in a later migration.

-- Content: tickets get a title and an order inside the sprint.
-- Columns are nullable and the "not null" rule is a NOT VALID check: it applies to new and changed rows
-- but does not fail on rows that may already exist.
alter table public.tickets add column title text;
alter table public.tickets add column position integer;
alter table public.tickets
  add constraint tickets_title_position_required check (title is not null and position is not null) not valid;
alter table public.tickets
  add constraint tickets_sprint_id_position_key unique (sprint_id, position);
alter table public.tickets
  add constraint tickets_type_check check (type in ('bugfix', 'feature', 'code_review')) not valid;
-- acceptance_criteria: jsonb array of { "id": "SLOT-101/API/AC1", "text": "..." } (ids follow docs/contracts/grade-report.md).

-- Ticket runs: statuses locked / open / in_progress / in_review / done, step timestamps, last counted grade run.
alter table public.ticket_runs drop constraint ticket_runs_status_check;
update public.ticket_runs set status = 'locked' where status = 'todo';
alter table public.ticket_runs alter column status set default 'locked';
alter table public.ticket_runs
  add constraint ticket_runs_status_check check (status in ('locked', 'open', 'in_progress', 'in_review', 'done'));
alter table public.ticket_runs add column read_at timestamptz;          -- step Read: the ticket page was opened
alter table public.ticket_runs add column branch text;                  -- branch name seen in a push
alter table public.ticket_runs add column branch_pushed_at timestamptz; -- step Branch: first push of the branch
alter table public.ticket_runs add column pushed_at timestamptz;        -- step Push: last push with commits
alter table public.ticket_runs add column head_sha text;                -- head commit of the linked PR
alter table public.ticket_runs add column last_run_id bigint;           -- last counted grade run (id, attempt)
alter table public.ticket_runs add column last_run_attempt integer;
alter table public.ticket_runs
  add constraint ticket_runs_sprint_run_id_ticket_id_key unique (sprint_run_id, ticket_id);
-- Already in init: pr_number, tests_result (jsonb), attempts, started_at, merged_at.

-- Sprint runs: completion and the reconcile throttle (60 s per run; a user has one active run at a time).
alter table public.sprint_runs add column completed_at timestamptz;
alter table public.sprint_runs add column reconciled_at timestamptz;

-- Activity feed. The row stores the event kind and parameters, not the text (rendering is in the UI copy).
-- dedupe_key makes "once" events idempotent: unique per user, NULL for events that may repeat.
create table public.activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  sprint_run_id uuid not null references public.sprint_runs(id) on delete cascade,
  ticket_run_id uuid references public.ticket_runs(id) on delete cascade,
  kind text not null check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'sprint_done'
  )),
  params jsonb not null default '{}'::jsonb,
  url text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  constraint activity_user_id_dedupe_key_key unique (user_id, dedupe_key)
);
create index activity_user_id_created_at_idx on public.activity(user_id, created_at desc);
create index activity_sprint_run_id_idx on public.activity(sprint_run_id);
create index activity_ticket_run_id_idx on public.activity(ticket_run_id);

alter table public.activity enable row level security;
revoke all on table public.activity from anon, authenticated;
grant select on table public.activity to authenticated;
grant select, insert on table public.activity to service_role;
create policy "activity_select_own" on public.activity
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- Seed: tickets of sprint 1 (all texts temporary).
insert into public.tickets (id, sprint_id, code, title, type, position, branch_name, test_suite, description, acceptance_criteria)
values
  ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000011', 'SLOT-101',
   '[mock] Fix a bug left by the last developer', 'bugfix', 1, 'slot-101-services-page', '["SLOT-101"]'::jsonb,
   '[mock] The services page was left with a bug by the previous developer. Find it and fix it. Spec: Screens › Services.',
   '[
     {"id": "SLOT-101/API/AC1", "text": "[mock] The services list returns all active services"},
     {"id": "SLOT-101/API/AC2", "text": "[mock] A service price is returned in the right currency format"},
     {"id": "SLOT-101/UI/AC1", "text": "[mock] The services page shows every service from the list"}
   ]'::jsonb),
  ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000011', 'SLOT-102',
   '[mock] Show free time slots', 'feature', 2, 'slot-102-free-slots', '["SLOT-102"]'::jsonb,
   '[mock] Clients pick a day and see the times they can book. Spec: Booking › Free slots.',
   '[
     {"id": "SLOT-102/API/AC1", "text": "[mock] Slots follow the salon''s working hours"},
     {"id": "SLOT-102/API/AC2", "text": "[mock] Booked times are not shown"},
     {"id": "SLOT-102/API/AC3", "text": "[mock] Breaks between appointments are respected"},
     {"id": "SLOT-102/UI/AC1", "text": "[mock] The page shows the free times of the chosen day"}
   ]'::jsonb),
  ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000011', 'SLOT-103',
   '[mock] Create a booking', 'feature', 3, 'slot-103-create-booking', '["SLOT-103"]'::jsonb,
   '[mock] A client books a free slot with a form. The server validates the input and refuses a double booking. Spec: Booking › Create.',
   '[
     {"id": "SLOT-103/API/AC1", "text": "[mock] POST /bookings creates a booking for a free slot"},
     {"id": "SLOT-103/API/AC2", "text": "[mock] Invalid input returns 400 with field errors"},
     {"id": "SLOT-103/API/AC3", "text": "[mock] A taken slot returns 409 Conflict"},
     {"id": "SLOT-103/UI/AC1", "text": "[mock] The form shows field errors and the confirmation"}
   ]'::jsonb)
on conflict (code) do update set
  sprint_id = excluded.sprint_id,
  title = excluded.title,
  type = excluded.type,
  position = excluded.position,
  branch_name = excluded.branch_name,
  test_suite = excluded.test_suite,
  description = excluded.description,
  acceptance_criteria = excluded.acceptance_criteria;
