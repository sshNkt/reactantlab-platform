-- RL-41: retention of github_events payloads.
-- Kind: ADDS ONLY (an index and a new function); compatible with the old code. The owner applies it BEFORE the PR is merged
-- (until then the cron step that calls the function logs a code and the sweep goes on).
--
-- After the term the payload is blanked to '{}' and the repository name (`repo`, it holds the student's login) to null. The row stays:
-- delivery_id (dedupe), repo_id, processed_at, claimed_at are untouched. Nothing reads payload or repo of stored rows (the webhook works
-- from the request body; dedupe goes by delivery_id).

-- Rows that still hold a payload, by age. The predicate is the same text as in github_events_redact_orphans and in the function below,
-- so the planner can use it for both.
create index github_events_unredacted_idx on public.github_events (received_at) where payload <> '{}'::jsonb;

-- Blanks at most p_limit rows older than p_older_than_days days, oldest first. Returns the number of rows changed.
create function public.github_events_redact_expired(p_older_than_days integer, p_limit integer) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_older_than_days is null or p_older_than_days < 1 then
    raise exception 'p_older_than_days must be at least 1';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 10000 then
    raise exception 'p_limit must be between 1 and 10000';
  end if;
  with doomed as (
    select e.id
    from public.github_events e
    where e.payload <> '{}'::jsonb
      and e.received_at < now() - make_interval(days => p_older_than_days)
    order by e.received_at
    limit p_limit
  )
  update public.github_events g
  set payload = '{}'::jsonb, repo = null
  from doomed
  where g.id = doomed.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.github_events_redact_expired(integer, integer) from public, anon, authenticated;
grant execute on function public.github_events_redact_expired(integer, integer) to service_role;
