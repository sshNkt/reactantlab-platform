-- RL-05: the key transitions of the ticket loop are database functions, each one a single transaction that checks its
-- conditions at the moment of the write.
--
-- Lock order, the same in every function: first the row of public.sprint_runs (FOR NO KEY UPDATE), then the needed rows of
-- public.ticket_runs (FOR NO KEY UPDATE; all rows of the sprint in id order when the sprint is settled). Two calls on one sprint
-- are therefore serialized and cannot deadlock on these rows.
--
-- A condition that is not met is not an error: the function returns jsonb with what it did (or why it did nothing).
-- Exceptions are for broken input only (null or non-positive ids / numbers, an empty head sha, a mode or status or result that
-- the caller must never send), in every public function including ticket_link_pr. A base other than main is a normal refusal.
--
-- Row locks are FOR NO KEY UPDATE, not FOR UPDATE: these functions never change a key (primary key / referenced unique column)
-- of sprint_runs or ticket_runs, and the weaker lock does not block the KEY SHARE locks that a foreign key check of an
-- activity insert (or any other writer) takes on the same rows. Two calls still exclude each other (NO KEY UPDATE conflicts
-- with itself), so the serialization above is unchanged.
--
-- Like claim_github_event: security invoker (runs with the rights of service_role, which has select/update on the loop
-- tables and select/insert on public.activity), empty search_path, full names, execute only for service_role.
-- The internal helpers live in the schema `private`, which is not exposed through the API (Supabase exposes `public` and
-- `graphql_public` by default, see `schemas` in supabase/config.toml; a schema is callable over HTTP only if it is listed in the
-- exposed schemas), and its usage is
-- granted to service_role only. A security invoker function calls them with the rights of its caller, so service_role
-- needs usage on the schema and execute on the helpers.
-- Apply before the code that calls these functions is deployed.
--
-- Postgres row locks: https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS
-- Exposed schemas: https://supabase.com/docs/guides/api/using-custom-schemas
--
-- Input check: the public functions raise an exception for input that no caller may send (null or non-positive ids / numbers,
-- an empty head sha). A condition that is merely not met is a normal jsonb result.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- Locks the sprint run and then the ticket run; returns the ticket run as it is after the lock (id is null: no such row).
create function private.lock_ticket_run(p_ticket_run_id uuid) returns public.ticket_runs
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sprint_run_id uuid;
  v public.ticket_runs;
begin
  select sprint_run_id into v_sprint_run_id from public.ticket_runs where id = p_ticket_run_id;
  if v_sprint_run_id is null then
    return v;
  end if;
  perform 1 from public.sprint_runs where id = v_sprint_run_id for no key update;
  select * into v from public.ticket_runs where id = p_ticket_run_id for no key update;
  return v;
end;
$$;

-- Settles the sprint (sprint run and its ticket runs are locked by the caller or locked here again, which is harmless):
-- the first locked ticket opens if every ticket before it is done; current_day is raised to 1 + done tickets (never lowered,
-- never above the number of tickets); all done -> completed_at where null + the feed row sprint_done (once).
create function private.sprint_settle_locked(p_sprint_run_id uuid) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_sprint_position integer;
  v_total integer;
  v_done integer;
  v_next_id uuid;
  v_next_position integer;
  v_opened boolean := false;
  v_completed boolean := false;
begin
  perform 1 from public.ticket_runs where sprint_run_id = p_sprint_run_id order by id for no key update;

  select count(*), count(*) filter (where status = 'done') into v_total, v_done
  from public.ticket_runs where sprint_run_id = p_sprint_run_id;
  if v_total = 0 then
    return jsonb_build_object('opened', false, 'completed', false);
  end if;

  select tr.id, t.position into v_next_id, v_next_position
  from public.ticket_runs tr join public.tickets t on t.id = tr.ticket_id
  where tr.sprint_run_id = p_sprint_run_id and tr.status = 'locked'
  order by t.position
  limit 1;
  if v_next_id is not null and not exists (
    select 1 from public.ticket_runs tr join public.tickets t on t.id = tr.ticket_id
    where tr.sprint_run_id = p_sprint_run_id and t.position < v_next_position and tr.status <> 'done'
  ) then
    update public.ticket_runs set status = 'open', started_at = now() where id = v_next_id and status = 'locked';
    v_opened := true;
  end if;

  update public.sprint_runs
  set current_day = least(1 + v_done, v_total)
  where id = p_sprint_run_id and current_day < least(1 + v_done, v_total);

  if v_done = v_total then
    update public.sprint_runs set completed_at = now() where id = p_sprint_run_id and completed_at is null;
    v_completed := found;
    select sr.user_id, s.position into v_user_id, v_sprint_position
    from public.sprint_runs sr join public.sprints s on s.id = sr.sprint_id
    where sr.id = p_sprint_run_id;
    insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, url, dedupe_key, created_at)
    values (v_user_id, p_sprint_run_id, null, 'sprint_done', jsonb_build_object('sprint', v_sprint_position), null,
            'sprint_done:' || p_sprint_run_id::text, clock_timestamp())
    on conflict (user_id, dedupe_key) do nothing;
  end if;

  return jsonb_build_object('opened', v_opened, 'completed', v_completed);
end;
$$;

-- Public entry for the reconcile: heals a sprint whose ticket is done but whose next ticket / day / completion did not follow.
create function public.sprint_settle(p_sprint_run_id uuid) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_sprint_run_id is null then
    raise exception 'sprint_settle: bad input';
  end if;
  perform 1 from public.sprint_runs where id = p_sprint_run_id for no key update;
  if not found then
    return jsonb_build_object('opened', false, 'completed', false, 'reason', 'not_found');
  end if;
  return private.sprint_settle_locked(p_sprint_run_id);
end;
$$;

-- Closes a locked ticket run: done, merged PR bound, remembered unpassed merge cleared, feed row `merged` (once per ticket),
-- then the sprint is settled - all in the caller's transaction.
create function private.ticket_close_locked(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_pr_branch text,
  p_merged_at timestamptz,
  p_repo_url text
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_code text;
begin
  select * into v from public.ticket_runs where id = p_ticket_run_id;
  select code into v_code from public.tickets where id = v.ticket_id;
  update public.ticket_runs
  set status = 'done',
      merged_at = coalesce(p_merged_at, now()),
      pr_number = p_pr,
      head_sha = p_head_sha,
      pr_branch = coalesce(p_pr_branch, pr_branch),
      merged_head_sha = null,
      merged_pr_number = null
  where id = p_ticket_run_id;
  insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, url, dedupe_key, created_at)
  values (v.user_id, v.sprint_run_id, v.id, 'merged', jsonb_build_object('ticket', v_code),
          p_repo_url || '/pull/' || p_pr::text, 'merged:' || v_code, clock_timestamp())
  on conflict (user_id, dedupe_key) do nothing;
  perform private.sprint_settle_locked(v.sprint_run_id);
end;
$$;

-- Binds a PR to a ticket run. Returns {linked, previous_pr, head_changed[, reason]}.
-- Only a ticket in work (open / in_progress / in_review) and only a PR into main. p_mode: keep = no other PR (the same PR
-- re-links); newer = no PR or a PR with a lower or equal number. Linking makes a remembered unpassed merge history
-- (merged_pr_number / merged_head_sha cleared). open -> in_progress; a new head (or another PR) takes in_review back to in_progress.
create function public.ticket_link_pr(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_base text,
  p_pr_branch text,
  p_mode text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_reason text;
  v_head_changed boolean;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_mode is null or p_mode not in ('keep', 'newer') then
    raise exception 'ticket_link_pr: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  v_reason := case
    when v.id is null then 'not_found'
    when v.status not in ('open', 'in_progress', 'in_review') then 'not_working'
    when p_base is distinct from 'main' then 'base'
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
create function public.ticket_unlink_pr(p_ticket_run_id uuid, p_pr integer) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 then
    raise exception 'ticket_unlink_pr: bad input';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null or v.status = 'done' or v.pr_number is distinct from p_pr then
    return jsonb_build_object('unlinked', false);
  end if;
  update public.ticket_runs
  set pr_number = null, head_sha = null, pr_branch = null, status = 'in_progress'
  where id = p_ticket_run_id;
  return jsonb_build_object('unlinked', true);
end;
$$;

-- Counts one grade run. Returns {outcome: applied | duplicate | stale}.
-- stale: no such ticket run, not in work, another PR than p_pr is linked, or the head is not p_head_sha.
-- duplicate: (p_run_id, p_attempt) is not newer than the last counted run.
-- attempts + 1 unless p_block (tests or CI changed: the run is handled, not an attempt). tests_result gets pr_number and
-- head_sha from the arguments, whatever p_result says.
create function public.ticket_apply_run(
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

-- A PR of the ticket was merged. Returns {result: done | already_done | unpassed | locked | not_found}.
-- done: the last counted report is a pass (no block) for exactly p_pr and p_head_sha, and the ticket has this PR linked (or
-- remembered as merged) -> ticket done, feed row `merged`, sprint settled; one transaction.
-- unpassed: otherwise -> feed row `merged_unpassed` (once per PR); if the ticket still has this PR it is unlinked, the merge is
-- remembered in merged_pr_number / merged_head_sha (never replacing a newer merged PR) and the ticket is in progress.
-- already_done: nothing is written except that the sprint is settled again (heals a state left by older code).
create function public.ticket_merge(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_merged_at timestamptz,
  p_repo_url text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_code text;
  v_passed boolean;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_repo_url is null or p_repo_url = '' then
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
        merged_head_sha = case when merged_pr_number is null or merged_pr_number <= p_pr then p_head_sha else merged_head_sha end,
        merged_pr_number = case when merged_pr_number is null or merged_pr_number <= p_pr then p_pr else merged_pr_number end
    where id = p_ticket_run_id;
  end if;
  return jsonb_build_object('result', 'unpassed');
end;
$$;

-- A passing run that arrives late for the head of a PR merged without a pass. Returns {outcome: done | stale | duplicate}.
-- Counted only if: the ticket is in work; merged_pr_number = p_pr and merged_head_sha = p_head_sha; no new PR is linked
-- (pr_number is null); the run is newer than the last counted one; the result is a pass without a block.
-- Then, in one transaction: result recorded (attempts + 1, last run, feed row tests_result), the merged PR bound, ticket done,
-- feed row `merged`, sprint settled. The checks at GitHub (merged, files, report) are done by the caller before.
create function public.ticket_apply_merged_run(
  p_ticket_run_id uuid,
  p_pr integer,
  p_head_sha text,
  p_pr_branch text,
  p_run_id bigint,
  p_attempt integer,
  p_result jsonb,
  p_merged_at timestamptz,
  p_repo_url text,
  p_tests_url text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.ticket_runs;
  v_code text;
  v_result jsonb;
begin
  if p_ticket_run_id is null or p_pr is null or p_pr < 1 or p_head_sha is null or p_head_sha = ''
     or p_run_id is null or p_run_id < 1 or p_attempt is null or p_attempt < 1
     or p_repo_url is null or p_repo_url = '' then
    raise exception 'ticket_apply_merged_run: bad input';
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    raise exception 'ticket_apply_merged_run: result must be an object';
  end if;
  v := private.lock_ticket_run(p_ticket_run_id);
  if v.id is null or v.status not in ('open', 'in_progress', 'in_review')
     or v.merged_pr_number is distinct from p_pr or v.merged_head_sha is distinct from p_head_sha
     or v.pr_number is not null
     or p_result ->> 'status' is distinct from 'passed' or p_result ->> 'block_reason' is not null then
    return jsonb_build_object('outcome', 'stale');
  end if;
  if v.last_run_id is not null and (
       p_run_id < v.last_run_id or (p_run_id = v.last_run_id and p_attempt <= coalesce(v.last_run_attempt, 0))
     ) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  select code into v_code from public.tickets where id = v.ticket_id;
  v_result := p_result || jsonb_build_object('pr_number', p_pr, 'head_sha', p_head_sha);
  update public.ticket_runs
  set tests_result = v_result,
      attempts = attempts + 1,
      last_run_id = p_run_id,
      last_run_attempt = p_attempt
  where id = p_ticket_run_id;
  insert into public.activity (user_id, sprint_run_id, ticket_run_id, kind, params, url, dedupe_key, created_at)
  values (v.user_id, v.sprint_run_id, v.id, 'tests_result',
          jsonb_build_object('ticket', v_code, 'passed', v_result -> 'passed', 'total', v_result -> 'total'),
          p_tests_url, 'tests:' || p_run_id::text || ':' || p_attempt::text, clock_timestamp())
  on conflict (user_id, dedupe_key) do nothing;
  perform private.ticket_close_locked(v.id, p_pr, p_head_sha, p_pr_branch, p_merged_at, p_repo_url);
  return jsonb_build_object('outcome', 'done');
end;
$$;

-- Reports counted before this migration have no pr_number. Where the ticket still has a PR and the report is for its head,
-- the report belongs to that PR. Other old reports stay without it and never close a ticket (ticket_merge needs the number).
update public.ticket_runs
set tests_result = tests_result || jsonb_build_object('pr_number', pr_number)
where tests_result is not null
  and pr_number is not null
  and not (tests_result ? 'pr_number')
  and tests_result ->> 'head_sha' = head_sha;

-- PUBLIC execute is revoked by default (20261117130000_default_privileges.sql); grant explicitly.
revoke all on function private.lock_ticket_run(uuid) from public, anon, authenticated;
revoke all on function private.sprint_settle_locked(uuid) from public, anon, authenticated;
revoke all on function public.sprint_settle(uuid) from public, anon, authenticated;
revoke all on function private.ticket_close_locked(uuid, integer, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.ticket_link_pr(uuid, integer, text, text, text, text) from public, anon, authenticated;
revoke all on function public.ticket_unlink_pr(uuid, integer) from public, anon, authenticated;
revoke all on function public.ticket_apply_run(uuid, integer, text, bigint, integer, jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.ticket_merge(uuid, integer, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.ticket_apply_merged_run(uuid, integer, text, text, bigint, integer, jsonb, timestamptz, text, text) from public, anon, authenticated;

grant execute on function private.lock_ticket_run(uuid) to service_role;
grant execute on function private.sprint_settle_locked(uuid) to service_role;
grant execute on function public.sprint_settle(uuid) to service_role;
grant execute on function private.ticket_close_locked(uuid, integer, text, text, timestamptz, text) to service_role;
grant execute on function public.ticket_link_pr(uuid, integer, text, text, text, text) to service_role;
grant execute on function public.ticket_unlink_pr(uuid, integer) to service_role;
grant execute on function public.ticket_apply_run(uuid, integer, text, bigint, integer, jsonb, text, boolean) to service_role;
grant execute on function public.ticket_merge(uuid, integer, text, timestamptz, text) to service_role;
grant execute on function public.ticket_apply_merged_run(uuid, integer, text, text, bigint, integer, jsonb, timestamptz, text, text) to service_role;
