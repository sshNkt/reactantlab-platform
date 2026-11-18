-- RL-05: the PR block shows the head branch of the linked PR (`head.ref`), not the branch of the last push.
-- Written when a PR is linked, cleared when it is unlinked. Rows linked before this column existed keep null
-- (the screen then falls back to ticket_runs.branch).
alter table public.ticket_runs add column pr_branch text;
