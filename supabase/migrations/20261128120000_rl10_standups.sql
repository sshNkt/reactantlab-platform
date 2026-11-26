-- RL-10: standup snapshot per ticket run, chat message dedupe, new feed kind.
-- No functions here. RLS stays on (enabled in 20261117120000_init.sql); the browser role keeps select-own only; every write is
-- done by the server with the secret key (service_role), which gets its grants explicitly below.

-- One standup per ticket run: the snapshot is written once when the ticket opens (on conflict do nothing).
alter table public.standups
  add constraint standups_ticket_run_id_key unique (ticket_run_id);
-- Set once when the user opens the Standup screen; null = unread (Home next step 5).
alter table public.standups
  add column read_at timestamptz;

-- A canned message of Kai (no AI) must be written once: `dedupe_key` is null for ordinary chat messages (nulls do not collide).
alter table public.chat_messages
  add column dedupe_key text;
alter table public.chat_messages
  add constraint chat_messages_ticket_run_id_dedupe_key_key unique (ticket_run_id, dedupe_key);

grant select, insert, update on table public.standups to service_role;
grant select, insert on table public.chat_messages to service_role;

-- Feed: "Ana posted today's standup" (params: ticketCode; one row per ticket run, dedupe key `standup_posted:<ticket run id>`).
-- The list is the one of 20261126120000_rl14_kai_pr.sql plus the new kind; no other change.
-- Apply before the code that writes this kind is deployed (a row with an unknown kind is refused by the constraint).
alter table public.activity drop constraint activity_kind_check;
alter table public.activity
  add constraint activity_kind_check check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'kai_pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'merged_unpassed', 'sprint_done', 'standup_posted'
  ));
