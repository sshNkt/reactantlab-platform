-- Atomic claim of a webhook delivery: only one handler runs per delivery id.
alter table public.github_events add column claimed_at timestamptz;
-- Owner mark of the current claim: release and markProcessed act only on their own claim.
alter table public.github_events add column claim_token uuid;

-- Returns jsonb: {status:'claimed', token} (caller must process; token marks this claim), {status:'processed'}
-- (done earlier) or {status:'in_progress'} (held by another handler).
-- security invoker: runs with the rights of service_role, which already has insert/update on github_events.
-- All time comparisons use now() of the database (the start time of the transaction), not the clock of the app instance.
create function public.claim_github_event(
  p_delivery_id text,
  p_event text,
  p_action text,
  p_repo text,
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
  insert into public.github_events (delivery_id, event, action, repo, payload, claimed_at, claim_token)
  values (p_delivery_id, p_event, p_action, p_repo, p_payload, now(), v_token)
  on conflict (delivery_id) do nothing
  returning id into v_id;
  if v_id is not null then
    return jsonb_build_object('status', 'claimed', 'token', v_token);
  end if;

  -- Row exists: take it over only if it is unfinished and the previous claim is free or expired.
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

-- PUBLIC execute is revoked by default (20261117130000_default_privileges.sql); grant explicitly.
revoke all on function public.claim_github_event(text, text, text, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.claim_github_event(text, text, text, text, jsonb, integer) to service_role;
