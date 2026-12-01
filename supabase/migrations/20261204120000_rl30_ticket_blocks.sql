-- RL-30: the FACT that a PR head was blocked (a secret in the diff, tests or CI changed, files outside the ticket), kept apart from `reviews`.
-- `reviews.block_reason` is the state of the last grade run of a head and is overwritten by the next one; the memory of the team (RL-11) and the
-- retro (RL-13b) read this table instead. Insert only: the server (service_role) adds rows, nothing updates or deletes them (rows go away with
-- their user or ticket run). Never holds a secret: `paths` are file paths (files with a secret, or files outside the ticket), nothing from the diff.
-- Apply before the code that writes blocks is deployed.

create table public.ticket_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  ticket_run_id uuid not null references public.ticket_runs(id) on delete cascade,
  head_sha text not null,
  pr_number integer not null,
  reason text not null check (reason in ('tests_or_ci_modified', 'secret_in_code', 'diff_outside_ticket')),
  paths text[] not null default '{}' check (cardinality(paths) <= 20),
  created_at timestamptz not null default now(),
  -- A repeated grade run, a redelivery or the reconcile writes the same fact again: once only.
  constraint ticket_blocks_head_reason_key unique (ticket_run_id, head_sha, reason)
);
create index ticket_blocks_user_id_idx on public.ticket_blocks(user_id, created_at desc);

alter table public.ticket_blocks enable row level security;
create policy "ticket_blocks_select_own" on public.ticket_blocks
  for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.ticket_blocks from anon, authenticated;
grant select on table public.ticket_blocks to authenticated;
revoke all on table public.ticket_blocks from service_role;
grant select, insert on table public.ticket_blocks to service_role;

-- Blocks that exist today: reviews whose last grade run was a tests-or-CI block (the other two reasons did not exist yet). The paths are not
-- known and stay empty. Safe to run once; the unique key makes a second run a no-op.
insert into public.ticket_blocks (user_id, ticket_run_id, head_sha, pr_number, reason, paths, created_at)
select r.user_id, r.ticket_run_id, r.head_sha, tr.pr_number, 'tests_or_ci_modified', '{}', r.created_at
from public.reviews r
join public.ticket_runs tr on tr.id = r.ticket_run_id
where r.block_reason = 'tests_or_ci_modified'
  and tr.pr_number is not null
on conflict (ticket_run_id, head_sha, reason) do nothing;
