-- RL-05 (third review, part E1): a revision of the ticket run row, and `no_report` kept apart from the order of confirmed runs.
--
-- Part 1 (P1-4): the re-read of a PR inside the same second must not roll back a newer snapshot.
--   Problem: ticket_link_pr / ticket_unlink_pr answer `same_time_conflict` when the snapshot has the same `updated_at` (resolution: one
--   second) as the recorded one but another state. The caller re-reads the PR and repeated the call with `p_reread = true`, which was
--   allowed to write. But between the conflict and the repeat another handler may have recorded an even fresher snapshot of the same
--   second; the re-read of the first handler (read BEFORE that write) then overwrote it.
--   Fix: `ticket_runs.revision` grows with every change of the row. The conflict answer carries the current revision; the repeat sends it
--   back as `p_expected_revision`. Under the row lock a write of the same second with another state is allowed ONLY if
--   `p_expected_revision = revision` (nothing has been written since the conflict); otherwise it is a `same_time_conflict` again, with
--   the new revision. An older time is `stale` always, with or without a revision.
--   Why a BEFORE UPDATE trigger and not a manual `revision = revision + 1` in each function: the trigger covers EVERY path that writes the
--   row (all RPCs of 20261119120000 / 20261119150000 / 20261122120000, and the plain updates of the store: recordBranch, setBranch,
--   recordPush, markInProgress, claim of the reconcile), also the ones added later; a manual increment is one forgotten line away from a
--   write that is invisible to the revision. The trigger also overrides a revision set by a caller. Cost: a write that changes nothing
--   about the PR (a push time, a branch head) also moves the revision, so a repeat may be refused once more than strictly needed; the
--   caller then reads the PR again with the new revision (at most MAX_REREADS times, then the error goes up and the reconcile heals it).
--   Neither of these refusals writes anything, so the failure mode is "one more re-read", never a rollback.
--   Locks as before: sprint_runs, then ticket_runs (private.lock_ticket_run, FOR NO KEY UPDATE); the revision is read under that lock.
--
-- Part 2 (P1-5): a run without a report (`no_report`) must not hide a valid run of the same head.
--   Problem: a no_report run took last_run_id / last_run_attempt, the position of the runs that are confirmed (counted with a report or
--   blocked). A valid run of the same head with a smaller id, arriving afterwards, was then skipped as "already counted"; and the
--   check "is there a valid result already" lived in the caller and went stale under concurrent writes.
--   Fix, all in ticket_apply_run (no argument is added: a no_report result is recognised by its own content, so the flag cannot
--   disagree with the result):
--     no_report = p_result.status = 'error' and p_result.error_kind = 'no_report' and p_result.block_reason is null.
--       (A blocked result has error_kind null and takes the confirmed path; it does not depend on the report.)
--   * columns no_report_run_id / no_report_run_attempt: the position of the last counted no_report run. A no_report run NEVER touches
--     last_run_id / last_run_attempt, and a run that is not a no_report NEVER reads the no_report position.
--   * a no_report run is `duplicate` when it is not newer than the confirmed position (an older run than a confirmed one is outdated)
--     or not newer than the no_report position (the repeat is idempotent).
--   * it is also `duplicate` (nothing written) when, under the lock, tests_result already stands for the same PR and the same head and
--     is not itself a no_report: a result that came from a report (passed / failed / error, or the blocked verdict) is never replaced
--     by the lack of a report, whatever the order of arrival. The decision is made here; the caller's own check is only an optimisation
--     that saves GitHub calls.
--   * attempts: unchanged semantics. A counted no_report run is an attempt (attempts + 1), once per distinct run (id, attempt); a
--     repeat of the same no_report run adds nothing; a blocked run is not an attempt (as before).
--   * a valid run with a smaller id than a no_report run is counted (the confirmed position was not moved) and replaces the no_report result.
--   Backfill: rows whose current result is a no_report keep its run in the no_report position and give the confirmed position back
--   (null): the old code had put the no_report run there, so the real confirmed position of such a row is unknown. Usually such a row has
--   no result from a report for its head. Known case: the old code could overwrite a valid result with a no_report run (the check lived in
--   the caller and went stale under concurrent writes); then the valid run that was lost is counted once more when it is seen again
--   (attempts + 1; the feed has no duplicate: its dedupe key is the run id and attempt).
-- Style as in 20261119150000_ticket_observed_state.sql: security invoker, empty search_path, input check (`raise exception 'bad input'`)
-- before any lock, execute only for service_role. The code and this migration are deployed TOGETHER: the old signatures of
-- ticket_link_pr / ticket_unlink_pr (with p_reread) are dropped.

alter table public.ticket_runs add column revision bigint not null default 0;
alter table public.ticket_runs add column no_report_run_id bigint;
alter table public.ticket_runs add column no_report_run_attempt integer;

-- Rows whose current result is a no_report: the run moves from the confirmed position to the no_report position.
update public.ticket_runs
set no_report_run_id = last_run_id,
    no_report_run_attempt = last_run_attempt,
    last_run_id = null,
    last_run_attempt = null
where tests_result ->> 'status' = 'error'
  and tests_result ->> 'error_kind' = 'no_report'
  and tests_result ->> 'block_reason' is null
  and last_run_id is not null;

create function private.ticket_runs_bump_revision() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  return new;
end;
$$;

create trigger ticket_runs_bump_revision
before update on public.ticket_runs
for each row execute function private.ticket_runs_bump_revision();

drop function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, boolean);
drop function public.ticket_unlink_pr(uuid, integer, timestamptz, boolean);

-- Binds a PR to a ticket run. Returns {linked, previous_pr, head_changed[, reason][, revision]}; reason: not_found | not_working | base |
-- stale | same_time_conflict | other_pr; revision (the current revision of the row) only with same_time_conflict.
-- Rule for the entry of p_pr in pr_observed (if there is none, there is nothing to compare):
--   p_observed_at <  entry -> stale, always;
--   p_observed_at =  entry, another recorded state -> same_time_conflict {revision}, unless p_expected_revision = revision (then it writes);
--   otherwise -> the write (or idempotent when the state is the same).
create function public.ticket_link_pr(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_base text,
  p_pr_branch text,
  p_mode text,
  p_observed_at timestamptz,
  p_expected_revision bigint default null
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
     or p_mode is null or p_mode not in ('keep', 'newer') or p_observed_at is null
     or (p_expected_revision is not null and p_expected_revision < 0) then
    raise exception 'ticket_link_pr: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  v_seen := (v.pr_observed ->> p_pr::text)::timestamptz;
  v_reason := case
    when v.id is null then 'not_found'
    when v.status not in ('open', 'in_progress', 'in_review') then 'not_working'
    when p_base is distinct from 'main' then 'base'
    when v_seen is not null and p_observed_at < v_seen then 'stale'
    when v_seen is not null and p_observed_at = v_seen
         and (v.pr_number is distinct from p_pr or v.head_sha is distinct from p_head_sha)
         and p_expected_revision is distinct from v.revision then 'same_time_conflict'
    when v.pr_number is not null and v.pr_number <> p_pr and (p_mode = 'keep' or v.pr_number > p_pr) then 'other_pr'
    else null
  end;
  if v_reason is not null then
    return jsonb_build_object('linked', false, 'previous_pr', v.pr_number, 'head_changed', false, 'reason', v_reason)
      || case when v_reason = 'same_time_conflict' then jsonb_build_object('revision', v.revision) else '{}'::jsonb end;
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
-- Returns {unlinked[, reason][, revision]}; reason: stale | same_time_conflict (nothing changed; revision only with the conflict).
-- The PR is recorded as open and linked; a closed snapshot of the same second cannot be ordered against it, so it writes only with
-- p_expected_revision = revision (nothing written since the conflict).
create function public.ticket_unlink_pr(p_ticket_run_id uuid, p_pr integer, p_observed_at timestamptz, p_expected_revision bigint default null) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_seen timestamptz;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_observed_at is null
     or (p_expected_revision is not null and p_expected_revision < 0) then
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
  if v_seen is not null and p_observed_at = v_seen and p_expected_revision is distinct from v.revision then
    return jsonb_build_object('unlinked', false, 'reason', 'same_time_conflict', 'revision', v.revision);
  end if;
  update public.ticket_runs
  set pr_number = null, head_sha = null, pr_branch = null, status = 'in_progress',
      pr_observed = pr_observed || jsonb_build_object(p_pr::text, p_observed_at)
  where id = p_ticket_run_id;
  return jsonb_build_object('unlinked', true);
end;
$$;

-- Counts one grade run. Returns {outcome: applied | duplicate | stale}. Same signature as in 20261119120000 (replaced in place).
-- stale: no such ticket run, not in work, another PR than p_pr is linked, or the head is not p_head_sha.
-- duplicate: the run is not newer than the position it is compared with (see the header, part 2); for a no_report run also: a result
-- of this PR and head that is not a no_report already stands.
-- attempts + 1 unless p_block (tests or CI changed: the run is handled, not an attempt). tests_result gets pr_number and
-- head_sha from the arguments, whatever p_result says.
create or replace function public.ticket_apply_run(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_run_id bigint,
  p_attempt integer,
  p_result jsonb,
  p_status text,
  p_block boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_no_report boolean;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_run_id is null or p_run_id < 1 or p_attempt is null or p_attempt < 1 then
    raise exception 'ticket_apply_run: bad input';
  end if;
  if p_status is null or p_status not in ('in_review', 'in_progress') then
    raise exception 'ticket_apply_run: bad status';
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    raise exception 'ticket_apply_run: result must be an object';
  end if;
  v_no_report := coalesce(
    p_result ->> 'status' = 'error' and p_result ->> 'error_kind' = 'no_report' and p_result ->> 'block_reason' is null,
    false
  );
  -- A lack of a report is never blocked and never takes the ticket to review.
  if v_no_report and (coalesce(p_block, false) or p_status <> 'in_progress') then
    raise exception 'ticket_apply_run: bad no_report';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null or v.status not in ('open', 'in_progress', 'in_review')
     or v.pr_number is distinct from p_pr or v.head_sha is distinct from p_head_sha then
    return jsonb_build_object('outcome', 'stale');
  end if;
  if v.last_run_id is not null and (
       p_run_id < v.last_run_id or (p_run_id = v.last_run_id and p_attempt <= coalesce(v.last_run_attempt, 0))
     ) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  if v_no_report then
    if v.no_report_run_id is not null and (
         p_run_id < v.no_report_run_id or (p_run_id = v.no_report_run_id and p_attempt <= coalesce(v.no_report_run_attempt, 0))
       ) then
      return jsonb_build_object('outcome', 'duplicate');
    end if;
    -- A result that came from a report of this PR and head is never replaced by the lack of a report.
    if v.tests_result is not null
       and v.tests_result ->> 'head_sha' = p_head_sha
       and v.tests_result -> 'pr_number' = to_jsonb(p_pr)
       and not coalesce(v.tests_result ->> 'status' = 'error' and v.tests_result ->> 'error_kind' = 'no_report', false) then
      return jsonb_build_object('outcome', 'duplicate');
    end if;
    update public.ticket_runs
    set tests_result = p_result || jsonb_build_object('pr_number', p_pr, 'head_sha', p_head_sha),
        attempts = attempts + 1,
        no_report_run_id = p_run_id,
        no_report_run_attempt = p_attempt,
        status = p_status
    where id = p_ticket_run_id;
    return jsonb_build_object('outcome', 'applied');
  end if;

  update public.ticket_runs
  set tests_result = p_result || jsonb_build_object('pr_number', p_pr, 'head_sha', p_head_sha),
      attempts = attempts + case when coalesce(p_block, false) then 0 else 1 end,
      last_run_id = p_run_id,
      last_run_attempt = p_attempt,
      status = p_status
  where id = p_ticket_run_id;
  return jsonb_build_object('outcome', 'applied');
end;
$$;

revoke all on function private.ticket_runs_bump_revision() from public, anon, authenticated;
revoke all on function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, bigint) from public, anon, authenticated;
revoke all on function public.ticket_unlink_pr(uuid, integer, timestamptz, bigint) from public, anon, authenticated;
revoke all on function public.ticket_apply_run(uuid, integer, text, bigint, integer, jsonb, text, boolean) from public, anon, authenticated;

grant execute on function public.ticket_link_pr(uuid, integer, text, text, text, text, timestamptz, bigint) to service_role;
grant execute on function public.ticket_unlink_pr(uuid, integer, timestamptz, bigint) to service_role;
grant execute on function public.ticket_apply_run(uuid, integer, text, bigint, integer, jsonb, text, boolean) to service_role;
