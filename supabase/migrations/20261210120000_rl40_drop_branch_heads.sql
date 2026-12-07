-- RL-40 (RL-25, migration 2 of 2): drop the old 3-argument ticket_record_branch_head and the column ticket_runs.branch_heads.
--
-- Kind: REMOVES objects that older code could rely on. Apply AFTER the code that no longer relies on them is live.
-- Condition (checked by search on main 1f862c2): no code reads or writes ticket_runs.branch_heads (the store selects branch_obs only and
-- derives TicketRun.branch_heads from it, lib/tickets/supabase-store.ts), and the only caller of the function is the store, with the four
-- arguments (p_ticket_run_id, p_branch, p_sha, p_observed_at). So the code of main already works with the database after this migration,
-- and this migration may be applied BEFORE this PR is merged. The code of this PR works with the database before it as well (it only
-- changes comments and tests). No old instance exists on production (owner, 03.12.2026), so there is no rollout window.
--
-- 1. The 4-argument function is replaced with the same body (create or replace: signature, return type, security invoker, empty
--    search_path, locking and all checks as in 20261205120000_rl25_branch_obs.sql) minus the one thing that is removed: it no longer
--    writes branch_heads. Done first, in the same transaction, so that no write goes to a column that is about to be dropped.
-- 2. The 3-argument function of 20261122120000 is dropped (no dependents: only the store called it, and it called the 4-argument one).
-- Repeatable: both drops use IF EXISTS, so a second run of the whole file (e.g. after a lock_timeout failure without a transaction) passes.
-- 3. The column is dropped, without cascade: if anything depends on it the migration fails and changes nothing.
--    ALTER TABLE ... DROP COLUMN takes ACCESS EXCLUSIVE on ticket_runs for a moment (no table rewrite, the column is only hidden);
--    it waits for running transactions on the table and blocks new ones behind it, so apply at low load.
-- Not reversible: the heads in branch_heads are lost. They are not needed: branch_obs holds the same shas (with the time of observation;
-- RL-25 backfilled it from branch_heads, and every write since then keeps both in step).

-- lock_timeout: if a long transaction holds ticket_runs, the migration fails after 5 s instead of queueing for ACCESS EXCLUSIVE and
-- holding up every other query on the table behind it. A plain session `set` (not `set local`) with a `reset` at the end, because the
-- migrations of this repository have no begin/commit of their own, so `set local` outside a transaction would do nothing; the reset keeps
-- the setting from leaking into later migrations of the same `supabase db push` session.
set lock_timeout = '5s';

create or replace function public.ticket_record_branch_head(p_ticket_run_id uuid, p_branch text, p_sha text, p_observed_at timestamptz) returns jsonb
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
      ) || jsonb_build_object(p_branch, jsonb_build_object('sha', p_sha, 'at', p_observed_at))
  where id = p_ticket_run_id;
  return jsonb_build_object('changed', true, 'stale', false);
end;
$$;

revoke all on function public.ticket_record_branch_head(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ticket_record_branch_head(uuid, text, text, timestamptz) to service_role;

drop function if exists public.ticket_record_branch_head(uuid, text, text);

alter table public.ticket_runs drop column if exists branch_heads;

reset lock_timeout;
