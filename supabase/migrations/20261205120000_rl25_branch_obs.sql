-- RL-25 (part 1, migration 1 of 2): order the writes of ONE branch head.
--
-- Problem: ticket_record_branch_head(uuid, text, text) of 20261122120000 keeps different branches apart (one statement), but does not
-- order two writes of the same branch: a late push webhook or a slow reconcile pass could write an old sha over a newer one, and a late
-- delete could erase the record of a branch that was created again. The next reconcile then counts a push that did not happen.
-- Fix: every record is an observation with the time it was made, ticket_runs.branch_obs:
--   { "<branch>": { "sha": "<sha>" | null, "at": "<timestamptz>" } }      sha null = a tombstone: the branch was deleted.
-- A write goes through only if its observation is NEWER than the recorded one. The clock is that of the application instance that read
-- GitHub (taken BEFORE the read). Accepted limit: the clocks of two instances may differ by a little; a write from the future is refused (5 min).
--
-- Two phases (deploy safety): this migration ADDS the column and a new 4-argument function NEXT TO the old one, and is applied BEFORE
-- the code. The old function and ticket_runs.branch_heads stay until migration 2, applied after the new code is deployed. The new
-- function also keeps branch_heads in step (as the old one did), so that an old instance that is still running during the rollout
-- keeps comparing against fresh heads.
--
-- Rules of the new function (answer {changed, stale}):
--   * input check ('bad input'): ticket run id, branch of 1..255 characters, observation time; a sha is a git object id (40 hex, or 64
--     for SHA-256, https://git-scm.com/docs/hash-function-transition) or null (deleted);
--   * p_observed_at > now() + 5 minutes: refused with an exception (a wrong clock must be loud, not silently dropped);
--   * p_observed_at <= the recorded `at` of this branch: stale, nothing written. EQUAL TIME IS STALE: two observations of one instant
--     cannot be ordered, and the one that is recorded already wins;
--   * newer, but the same sha as recorded (or a tombstone over a tombstone): nothing written, `at` is not moved (every write of the row
--     moves ticket_runs.revision by a trigger, see 20261123120000; a write that changes nothing would only cause needless conflicts);
--   * otherwise the record of this branch is replaced; tombstones older than a day are dropped in the same write.
-- The row is locked with private.lock_ticket_run (sprint run first, then ticket run) like every other transition.
-- Style as in 20261119120000: security invoker, empty search_path, execute only for service_role.

alter table public.ticket_runs add column branch_obs jsonb not null default '{}'::jsonb;

-- Backfill from branch_heads. NOTE: the update moves ticket_runs.revision of every row that has heads (trigger of 20261123120000), so a
-- transition in flight may get a conflict and retry: apply at low load.
-- The time of the migration is the time of the observation; (ticket_runs has no updated_at).
update public.ticket_runs t
set branch_obs = (
  select coalesce(jsonb_object_agg(e.key, jsonb_build_object('sha', e.value, 'at', now())), '{}'::jsonb)
  from jsonb_each_text(t.branch_heads) as e
)
where t.branch_heads <> '{}'::jsonb;

create function public.ticket_record_branch_head(p_ticket_run_id uuid, p_branch text, p_sha text, p_observed_at timestamptz) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_obs jsonb;
  v_at timestamptz;
  v_has_sha boolean;
begin
  if p_ticket_run_id is null
     or p_branch is null or char_length(p_branch) not between 1 and 255
     or p_observed_at is null
     or (p_sha is not null and p_sha !~ '^[0-9a-f]{40}([0-9a-f]{24})?$') then
    raise exception 'ticket_record_branch_head: bad input';
  end if;
  if p_observed_at > now() + interval '5 minutes' then
    raise exception 'ticket_record_branch_head: observation is in the future';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null then
    return jsonb_build_object('changed', false, 'stale', false);
  end if;

  v_obs := v.branch_obs -> p_branch;
  if v_obs is not null then
    v_at := (v_obs ->> 'at')::timestamptz;
    if p_observed_at <= v_at then
      return jsonb_build_object('changed', false, 'stale', true);
    end if;
    v_has_sha := (v_obs ->> 'sha') is not null;
    if (p_sha is null and not v_has_sha) or (p_sha is not null and (v_obs ->> 'sha') = p_sha) then
      return jsonb_build_object('changed', false, 'stale', false);
    end if;
  end if;

  update public.ticket_runs
  set branch_obs = (
        select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
        from jsonb_each(v.branch_obs) as e
        where e.key <> p_branch
          and not (e.value -> 'sha' = 'null'::jsonb and (e.value ->> 'at')::timestamptz < now() - interval '1 day')
      ) || jsonb_build_object(p_branch, jsonb_build_object('sha', p_sha, 'at', p_observed_at)),
      -- kept in step for old instances during the rollout; dropped with the column in migration 2
      branch_heads = case when p_sha is null then v.branch_heads - p_branch else v.branch_heads || jsonb_build_object(p_branch, p_sha) end
  where id = p_ticket_run_id;
  return jsonb_build_object('changed', true, 'stale', false);
end;
$$;

revoke all on function public.ticket_record_branch_head(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ticket_record_branch_head(uuid, text, text, timestamptz) to service_role;
