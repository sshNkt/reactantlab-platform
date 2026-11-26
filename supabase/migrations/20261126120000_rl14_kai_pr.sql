-- RL-14: Kai opens a pull request in the student's repository (code_review ticket). The feed gets a new event kind,
-- `kai_pr_opened` (params: pr, ticket; one row per PR, dedupe key `kai_pr_opened:<pr>`): "Kai opened PR #N for SLOT-202".
-- The list is the one of 20261118150000_activity_merged_unpassed.sql plus the new kind; no other change.
-- Apply before the code that writes this kind is deployed (a row with an unknown kind is refused by the constraint).
alter table public.activity drop constraint activity_kind_check;
alter table public.activity
  add constraint activity_kind_check check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'kai_pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'merged_unpassed', 'sprint_done'
  ));
