-- RL-16: account deletion and sign-in again.
-- Order of rollout: apply this migration, then deploy the code (the code calls claim_github_event_v2 and the new columns).
-- NOTE (irreversible): once the cron runs github_events_redact_orphans, the payload of ALL historical events of repositories that do not
-- belong to a live run (and of events the app does not handle) is blanked to '{}' and `repo` to null. The rows stay (dedupe, claims).
-- Style as in 20261117130000 / 20261205130000: security invoker, empty search_path, execute only for service_role.

-- Deletion state of a user. Set by the server only (the client roles have no write grants on users).
--   deletion_started_at     : the deletion was confirmed; from now on the user counts as "being deleted" everywhere. Never cleared.
--   deletion_claimed_at     : lease of the worker that runs the deletion (action or cron).
--   deletion_needs_owner_at : the repository did not match what the user's run says; the deletion stops, the owner decides.
alter table public.users add column deletion_started_at timestamptz;
alter table public.users add column deletion_claimed_at timestamptz;
alter table public.users add column deletion_needs_owner_at timestamptz;
create index users_deletion_pending_idx on public.users (deletion_claimed_at nulls first)
  where deletion_started_at is not null and deletion_needs_owner_at is null;

-- The repository id of a delivery: lets the deletion find and blank the payloads of one repository.
alter table public.github_events add column repo_id bigint;
create index github_events_repo_id_idx on public.github_events (repo_id);
update public.github_events
set repo_id = (payload->'repository'->>'id')::bigint
where repo_id is null
  and jsonb_typeof(payload->'repository'->'id') = 'number';

-- claim_github_event with the repository id. The old function stays until the code that calls it is gone (a later migration drops it).
create function public.claim_github_event_v2(
  p_delivery_id text,
  p_event text,
  p_action text,
  p_repo text,
  p_repo_id bigint,
  p_payload jsonb,
  p_lease_seconds integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_processed timestamptz;
  v_token uuid := gen_random_uuid();
begin
  insert into public.github_events (delivery_id, event, action, repo, repo_id, payload, claimed_at, claim_token)
  values (p_delivery_id, p_event, p_action, p_repo, p_repo_id, p_payload, now(), v_token)
  on conflict (delivery_id) do nothing
  returning id into v_id;
  if v_id is not null then
    return jsonb_build_object('status', 'claimed', 'token', v_token);
  end if;

  update public.github_events
  set claimed_at = now(), claim_token = v_token
  where delivery_id = p_delivery_id
    and processed_at is null
    and (claimed_at is null or claimed_at < now() - make_interval(secs => p_lease_seconds))
  returning id into v_id;
  if v_id is not null then
    return jsonb_build_object('status', 'claimed', 'token', v_token);
  end if;

  select processed_at into v_processed from public.github_events where delivery_id = p_delivery_id;
  if v_processed is not null then
    return jsonb_build_object('status', 'processed');
  end if;
  return jsonb_build_object('status', 'in_progress');
end;
$$;

-- Lease of the deletion: one worker at a time. Returns the value of deletion_claimed_at this caller set (its token), or null when
-- another worker holds the lease.
create function public.users_claim_deletion(p_user_id uuid, p_lease_seconds integer) returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_at timestamptz;
begin
  update public.users
  set deletion_claimed_at = now()
  where id = p_user_id
    and deletion_started_at is not null
    and (deletion_claimed_at is null or deletion_claimed_at < now() - make_interval(secs => p_lease_seconds))
  returning deletion_claimed_at into v_at;
  return v_at;
end;
$$;

-- Frees the lease after a failed or waiting attempt, but with a delay: the lease ends 60 seconds from now (not at once), so a double
-- click on "Try again" does not start a second pass. Only the owner of the lease (the value returned by users_claim_deletion) may release
-- it; a worker whose lease was taken over changes nothing. The value stays an old timestamp, so the user moves to the back of the cron
-- queue (ordered by deletion_claimed_at). Returns true if the lease was released.
create function public.users_release_deletion(p_user_id uuid, p_claimed_at timestamptz, p_lease_seconds integer) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.users
  set deletion_claimed_at = now() - make_interval(secs => greatest(p_lease_seconds - 60, 0))
  where id = p_user_id and deletion_started_at is not null and deletion_claimed_at = p_claimed_at
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- Blanks the payload (and the repository name) of deliveries that no live run needs: no repo_id, or a repo_id that is not the repository
-- of a run of a user without the deletion mark, or an event the app does not handle. The row stays (it holds dedupe and the claim).
-- Only rows whose payload is not empty yet, in batches of p_limit. Returns the number of rows changed.
create function public.github_events_redact_orphans(p_limit integer) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  with doomed as (
    select e.id
    from public.github_events e
    where e.payload <> '{}'::jsonb
      and (
        e.repo_id is null
        or e.event not in ('pull_request', 'pull_request_review', 'workflow_run', 'member', 'push')
        or not exists (
          select 1
          from public.sprint_runs r
          join public.users u on u.id = r.user_id
          where r.repo_id = e.repo_id and u.deletion_started_at is null
        )
      )
    order by e.received_at
    limit greatest(coalesce(p_limit, 0), 0)
  )
  update public.github_events g
  set payload = '{}'::jsonb, repo = null
  from doomed
  where g.id = doomed.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.claim_github_event_v2(text, text, text, text, bigint, jsonb, integer) from public, anon, authenticated;
revoke all on function public.users_claim_deletion(uuid, integer) from public, anon, authenticated;
revoke all on function public.users_release_deletion(uuid, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.github_events_redact_orphans(integer) from public, anon, authenticated;
grant execute on function public.claim_github_event_v2(text, text, text, text, bigint, jsonb, integer) to service_role;
grant execute on function public.users_claim_deletion(uuid, integer) to service_role;
grant execute on function public.users_release_deletion(uuid, timestamptz, integer) to service_role;
grant execute on function public.github_events_redact_orphans(integer) to service_role;
