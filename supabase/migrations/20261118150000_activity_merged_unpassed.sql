-- RL-05: a PR merged without passing tests does not close the ticket.
-- 1) The feed gets a new event kind, `merged_unpassed` (params: pr, ticket, head_sha; one row per PR): the history line.
-- 2) The ticket run remembers the merged PR that did not pass, in the run itself (the state lives in ticket_runs, not in the
--    content table `tickets`): `merged_head_sha` (the head of that PR) and `merged_pr_number`. They drive the red Tests step
--    until a new PR is linked, and a late passing run of exactly that head (it closes the ticket). They are cleared when the
--    ticket is done and when a new PR is linked.
-- Apply before the code that writes this kind and these columns is deployed.
alter table public.ticket_runs add column merged_head_sha text;
alter table public.ticket_runs add column merged_pr_number integer;

alter table public.activity drop constraint activity_kind_check;
alter table public.activity
  add constraint activity_kind_check check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'merged_unpassed', 'sprint_done'
  ));
