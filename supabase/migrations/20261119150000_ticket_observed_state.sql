-- RL-05 (repeat review, part D1): a snapshot of a pull request that was read EARLIER must never overwrite one that was read LATER.
--
-- Problem: the webhook handlers read the PR from GitHub and then call ticket_link_pr / ticket_unlink_pr / ticket_merge. Two handlers
-- of one PR can run at once, and the one that read the older state may write last (an old head sha over a new one; an old `closed`
-- over a reopened PR; an old `open` over a closed one).
--
-- Fix: every one of the three functions takes `p_observed_at` = `updated_at` of the PR as GitHub returned it
-- (https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request, field `updated_at`) and compares it, under the row lock, with the
-- time of the last observation of THE SAME PR that changed the ticket run. The ticket run remembers observations per PR:
--   pr_observed jsonb  { "<pr number>": "<updated_at of the last snapshot of that PR that was written>" }.
-- Why per PR and not one pair of columns: after PR 5 is closed, PR 6 may be linked and closed in turn; one slot would then hold
-- PR 6's observation, and a late `open` snapshot of PR 5 would no longer be recognised and could bind a closed PR. With one entry per
-- PR the late snapshot of PR 5 is compared with PR 5's own entry. Entries of other PRs are never touched (a write adds or replaces
-- the entry of its own PR only). The map is as small as the number of PRs a ticket ever had.
-- Snapshots of DIFFERENT PRs are not ordered by `updated_at` (each has its own clock); they keep using the number rules (keep / newer).
--
-- Rule inside ticket_link_pr / ticket_unlink_pr, under the lock, for the entry of p_pr (if there is none, there is nothing to compare):
--   p_observed_at <  entry                                            -> {reason: 'stale'}, nothing changes, always;
--   p_observed_at =  entry, the recorded state differs                -> without p_reread: {reason: 'same_time_conflict'}, nothing changes;
--       (link: the PR is linked with another head sha, or is not linked to this ticket at all, i.e. it is recorded under this time as
--       unlinked / merged / displaced by a newer PR; unlink: the PR is still recorded as open and linked)
--       A PR that was displaced by a newer PR of the ticket and is re-bound unchanged also meets this conflict once: the caller reads
--       it again (one extra get-a-pull-request) and the re-read (p_reread) binds it, so the result is the same, one read later.
--                                                                        with p_reread = true: the write is allowed (see below);
--   p_observed_at =  entry, the state is the same                     -> idempotent, as before;
--   otherwise                                                         -> the write, and the entry of p_pr = p_observed_at.
-- `updated_at` has a resolution of one second, so inside one second the order of two snapshots is unknown. The first attempt that
-- meets the same second with another state writes nothing and returns same_time_conflict; the caller then reads the PR AGAIN from
-- GitHub and repeats with p_reread = true. A snapshot read after the conflict is read after the commit of the recorded one, so it is
-- not older than it: it may overwrite it (when GitHub still shows the recorded state, the write changes nothing). Without p_reread
-- a conflict would repeat for ever whenever GitHub itself holds the other state in that second. Nothing re-delivers a failed webhook
-- by itself (https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries), so the conflict must be resolved
-- by the caller's re-read, not by waiting for a redelivery.
-- ticket_merge has no such case: a merge is terminal, so a merged snapshot of the same second is never older than what is
-- recorded (and the reconcile itself links and then merges one snapshot with one time). It is refused only as stale.
-- Linking ANOTHER PR does not touch the entries of other PRs. Unlinking and merging record the entry of their PR, so an older
-- `open` snapshot of the same PR that arrives afterwards is `stale` and cannot bind it again.
-- Known limit: an observation exists only for PRs that went through these functions (a PR never seen has no entry).
--
-- Also here:
--   * branch_heads: for part D3 (branch reconcile). Last seen head sha per branch, { "<branch>": "<sha>" }; only the column now, nothing
--     reads or writes it yet.
--   * the old signatures of ticket_link_pr / ticket_unlink_pr / ticket_merge are dropped: the code and this migration are deployed
--     TOGETHER (the old code calls the old signatures, the new code the new ones; there is no overlap window to support).
--   * old reports lose pr_number (see the end).
-- Style as in 20261119120000_ticket_transitions.sql: security invoker, empty search_path, input check (`raise exception 'bad input'`)
-- before any lock, lock order sprint_runs -> ticket_runs (private.lock_ticket_run, FOR NO KEY UPDATE), execute only for service_role.

alter table public.ticket_runs add column pr_observed jsonb not null default '{}'::jsonb;
alter table public.ticket_runs add column branch_heads jsonb not null default '{}'::jsonb;

drop function public.ticket_link_pr(uuid, integer, text, text, text, text);
drop function public.ticket_unlink_pr(uuid, integer);
drop function public.ticket_merge(uuid, integer, text, timestamptz, text);

-- Binds a PR to a ticket run. Returns {linked, previous_pr, head_changed[, reason]}; reason: not_found | not_working | base |
-- stale | same_time_conflict | other_pr.
-- Only a ticket in work (open / in_progress / in_review) and only a PR into main. p_mode: keep = no other PR (the same PR
-- re-links); newer = no PR or a PR with a lower or equal number. Linking makes a remembered unpassed merge history
-- (merged_pr_number / merged_head_sha cleared). open -> in_progress; a new head (or another PR) takes in_review back to in_progress.
create function public.ticket_link_pr(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_base text,
  p_pr_branch text,
  p_mode text,
  p_observed_at timestamptz,
  p_reread boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_reason text;
  v_head_changed boolean;
  v_seen timestamptz;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_mode is null or p_mode not in ('keep', 'newer') or p_observed_at is null or p_reread is null then
    raise exception 'ticket_link_pr: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  v_seen := (v.pr_observed ->> p_pr::text)::timestamptz;
  v_reason := case
    when v.id is null then 'not_found'
    when v.status not in ('open', 'in_progress', 'in_review') then 'not_working'
    when p_base is distinct from 'main' then 'base'
    when v_seen is not null and p_observed_at < v_seen then 'stale'
    when v_seen is not null and p_observed_at = v_seen and not p_reread
         and (v.pr_number is distinct from p_pr or v.head_sha is distinct from p_head_sha) then 'same_time_conflict'
    when v.pr_number is not null and v.pr_number <> p_pr and (p_mode = 'keep' or v.pr_number > p_pr) then 'other_pr'
    else null
  end;
  if v_reason is not null then
    return jsonb_build_object('linked', false, 'previous_pr', v.pr_number, 'head_changed', false, 'reason', v_reason);
  end if;

  v_head_changed := v.head_sha is not null and v.head_sha <> p_head_sha;
  update public.ticket_runs
  set pr_number = p_pr,
      head_sha = p_head_sha,
      pr_branch = p_pr_branch,
      pr_observed = pr_observed || jsonb_build_object(p_pr::text, p_observed_at),
      merged_head_sha = null,
      merged_pr_number = null,
      status = case
        when status = 'open' then 'in_progress'
        when status = 'in_review' and (v_head_changed or v.pr_number is distinct from p_pr) then 'in_progress'
        else status
      end
  where id = p_ticket_run_id;
  return jsonb_build_object('linked', true, 'previous_pr', v.pr_number, 'head_changed', v_head_changed);
end;
$$;

-- The PR was closed without a merge: unlink it, ticket back in progress. Only if the ticket is not done and has this PR.
-- Returns {unlinked[, reason]}; reason: stale | same_time_conflict (nothing changed); a PR that is not linked is {unlinked: false}.
-- The observation of the closed PR is recorded, so an older `open` snapshot of it cannot bind it again.
create function public.ticket_unlink_pr(p_ticket_run_id uuid, p_pr integer, p_observed_at timestamptz, p_reread boolean default false) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_seen timestamptz;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_observed_at is null or p_reread is null then
    raise exception 'ticket_unlink_pr: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null or v.status = 'done' or v.pr_number is distinct from p_pr then
    return jsonb_build_object('unlinked', false);
  end if;
  v_seen := (v.pr_observed ->> p_pr::text)::timestamptz;
  if v_seen is not null and p_observed_at < v_seen then
    return jsonb_build_object('unlinked', false, 'reason', 'stale');
  end if;
  -- The PR is recorded as open and linked; a closed snapshot with the same time cannot be ordered against it (unless re-read).
  if v_seen is not null and p_observed_at = v_seen and not p_reread then
    return jsonb_build_object('unlinked', false, 'reason', 'same_time_conflict');
  end if;
  update public.ticket_runs
  set pr_number = null, head_sha = null, pr_branch = null, status = 'in_progress',
      pr_observed = pr_observed || jsonb_build_object(p_pr::text, p_observed_at)
  where id = p_ticket_run_id;
  return jsonb_build_object('unlinked', true);
end;
$$;

-- A PR of the ticket was merged. Returns {result: done | already_done | unpassed | locked | not_found | stale}.
-- done: the last counted report is a pass (no block) for exactly p_pr and p_head_sha, and the ticket has this PR linked (or
-- remembered as merged) -> ticket done, feed row `merged`, sprint settled; one transaction.
-- unpassed: otherwise -> feed row `merged_unpassed` (once per PR); if the ticket still has this PR it is unlinked, the merge is
-- remembered in merged_pr_number / merged_head_sha (never replacing a newer merged PR) and the ticket is in progress.
-- already_done: nothing is written except that the sprint is settled again (heals a state left by older code).
-- stale: the snapshot is older than the observation of this PR already recorded; nothing is written (not even the feed row).
create function public.ticket_merge(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_merged_at timestamptz,
  p_repo_url text,
  p_observed_at timestamptz
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_code text;
  v_passed boolean;
  v_seen timestamptz;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_repo_url is null or p_repo_url = '' or p_observed_at is null then
    raise exception 'ticket_merge: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v.status = 'done' then
    perform private.sprint_settle_locked(v.sprint_run_id);
    return jsonb_build_object('result', 'already_done');
  end if;
  if v.status = 'locked' then
    return jsonb_build_object('result', 'locked');
  end if;
  v_seen := (v.pr_observed ->> p_pr::text)::timestamptz;
  if v_seen is not null and p_observed_at < v_seen then
    return jsonb_build_object('result', 'stale');
  end if;

  v_passed := coalesce(
    v.tests_result is not null
    and v.tests_result ->> 'status' = 'passed'
    and v.tests_result ->> 'block_reason' is null
    and v.tests_result -> 'pr_number' = to_jsonb(p_pr)
    and v.tests_result ->> 'head_sha' = p_head_sha
    and (v.pr_number = p_pr or v.merged_pr_number = p_pr),
    false
  );
  if v_passed then
    perform private.ticket_close_locked(v.id, p_pr, p_head_sha, null, p_merged_at, p_repo_url);
    return jsonb_build_object('result', 'done');
  end if;

  select code into v_code from public.tickets where id = v.ticket_id;
  insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, url, dedupe_key, created_at)
  values (v.user_id, v.sprint_run_id, v.id, 'merged_unpassed',
          jsonb_build_object('pr', p_pr, 'ticket', v_code, 'head_sha', p_head_sha),
          p_repo_url || '/pull/' || p_pr::text, 'merged_unpassed:' || p_pr::text, clock_timestamp())
  on conflict (user_id, dedupe_key) do nothing;
  if v.pr_number = p_pr then
    update public.ticket_runs
    set pr_number = null,
        head_sha = null,
        pr_branch = null,
        status = 'in_progress',
        pr_observed = pr_observed || jsonb_build_object(p_pr::text, p_observed_at),
        merged_head_sha = case when merged_pr_number is null or merged_pr_number <= p_pr then p_head_sha else merged_head_sha end,
        merged_pr_number = case when merged_pr_number is null or merged_pr_number <= p_pr then p_pr else merged_pr_number end
    where id = p_ticket_run_id;
  else
    -- Another PR (or none) is linked: only the observation of this PR, so that an older `open` snapshot cannot bind it later.
    update public.ticket_runs set pr_observed = pr_observed || jsonb_build_object(p_pr::text, p_observed_at) where id = p_ticket_run_id;
  end if;
  return jsonb_build_object('result', 'unpassed');
end;
$$;

-- Owner's decision (variant 1): the backfill of 20261119120000 attributed an old report to the PR that is linked now when only the
-- head sha matched, but the link could have changed since. Every pr_number in tests_result is removed; a report without a number never
-- closes a ticket (ticket_merge needs it) and is not shown as current, until the grade runs again and writes the number from a
-- confirmed PR. (This also clears numbers written by the new functions if 20261119120000 was already in use: they come back with the
-- next counted run.) 20261119120000 itself is not changed.
update public.ticket_runs
set tests_result = tests_result - 'pr_number'
where tests_result ? 'pr_number';

revoke all on function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.ticket_unlink_pr(uuid, integer, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.ticket_merge(uuid, integer, text, timestamptz, text, timestamptz) from public, anon, authenticated;

grant execute on function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, boolean) to service_role;
grant execute on function public.ticket_unlink_pr(uuid, integer, timestamptz, boolean) to service_role;
grant execute on function public.ticket_merge(uuid, integer, text, timestamptz, text, timestamptz) to service_role;
