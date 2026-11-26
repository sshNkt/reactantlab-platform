-- RL-12: journal of AI calls, atomic budget reservation and month spend query.
-- Only the server (service_role) reads and writes: RLS on, no policies, explicit grants.
-- Limits (global ceiling, per-user ceiling, per-ticket count) come from the app code as parameters, not from this file.

create table public.ai_calls (
  id uuid primary key default gen_random_uuid(),
  -- set null, not cascade: deleting an account must not free the budget already spent in the month.
  user_id uuid references public.users(id) on delete set null,
  sprint_run_id uuid references public.sprint_runs(id) on delete set null,
  ticket_run_id uuid references public.ticket_runs(id) on delete set null,
  purpose text not null check (purpose in ('review', 'chat', 'standup', 'memory', 'retro')),
  provider text not null,
  model text not null,
  status text not null default 'reserved' check (status in ('reserved', 'ok', 'error')),
  input_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  output_tokens integer,
  estimated_cost_usd numeric(12, 6) not null,
  cost_usd numeric(12, 6),
  latency_ms integer,
  error_code text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index ai_calls_created_at_idx on public.ai_calls (created_at);
create index ai_calls_user_created_at_idx on public.ai_calls (user_id, created_at);
create index ai_calls_ticket_run_purpose_idx on public.ai_calls (ticket_run_id, purpose);

alter table public.ai_calls enable row level security;
revoke all on table public.ai_calls from anon, authenticated;
grant select, insert, update on table public.ai_calls to service_role;

-- Spend of the current UTC calendar month. ok/error count by cost_usd (null counts as 0); every reservation that was never
-- finished counts by its estimate, however old: a call that hung or whose finish was lost may have been billed, so the
-- budget stays on the safe side. p_user_id null means the global total. security invoker: runs with the rights of service_role.
create function public.ai_month_spend(p_user_id uuid)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(
    case
      when c.status = 'reserved' then c.estimated_cost_usd
      else coalesce(c.cost_usd, 0)
    end
  ), 0)
  from public.ai_calls c
  where c.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
    and (p_user_id is null or c.user_id = p_user_id);
$$;

-- Returns jsonb: {status:'reserved', id, month_spend_usd} or {status:'denied', reason, month_spend_usd}
-- reason: 'ticket_limit' | 'user_budget' | 'global_budget'. month_spend_usd is the global spend before this reservation.
-- p_stale_minutes applies only to the per-ticket count: an unfinished reservation older than that no longer uses up a review/message.
-- One transaction-level advisory lock serialises all reservations, so two parallel calls cannot both pass the check.
create function public.reserve_ai_call(
  p_user_id uuid,
  p_sprint_run_id uuid,
  p_ticket_run_id uuid,
  p_purpose text,
  p_provider text,
  p_model text,
  p_estimated_cost_usd numeric,
  p_global_budget_usd numeric,
  p_user_budget_usd numeric,
  p_ticket_limit integer,
  p_stale_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_global numeric;
  v_user numeric;
  v_count integer;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('ai_calls:reserve'));

  v_global := public.ai_month_spend(null);

  if p_ticket_run_id is not null and p_ticket_limit is not null then
    select count(*) into v_count
    from public.ai_calls c
    where c.ticket_run_id = p_ticket_run_id
      and c.purpose = p_purpose
      and (c.status = 'ok' or (c.status = 'reserved' and c.created_at > now() - make_interval(mins => p_stale_minutes)));
    if v_count >= p_ticket_limit then
      return jsonb_build_object('status', 'denied', 'reason', 'ticket_limit', 'month_spend_usd', v_global);
    end if;
  end if;

  if v_global + p_estimated_cost_usd > p_global_budget_usd then
    return jsonb_build_object('status', 'denied', 'reason', 'global_budget', 'month_spend_usd', v_global);
  end if;

  if p_user_id is not null then
    v_user := public.ai_month_spend(p_user_id);
    if v_user + p_estimated_cost_usd > p_user_budget_usd then
      return jsonb_build_object('status', 'denied', 'reason', 'user_budget', 'month_spend_usd', v_global);
    end if;
  end if;

  insert into public.ai_calls (user_id, sprint_run_id, ticket_run_id, purpose, provider, model, status, estimated_cost_usd)
  values (p_user_id, p_sprint_run_id, p_ticket_run_id, p_purpose, p_provider, p_model, 'reserved', p_estimated_cost_usd)
  returning id into v_id;
  return jsonb_build_object('status', 'reserved', 'id', v_id, 'month_spend_usd', v_global);
end;
$$;

-- Turns a reservation into ok/error. Returns true if a reserved row was updated, false if it was not found or already finished.
create function public.finish_ai_call(
  p_id uuid,
  p_status text,
  p_input_tokens integer,
  p_cache_read_tokens integer,
  p_cache_write_tokens integer,
  p_output_tokens integer,
  p_cost_usd numeric,
  p_latency_ms integer,
  p_error_code text
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_status not in ('ok', 'error') then
    raise exception 'finish_ai_call: bad status' using errcode = 'check_violation';
  end if;
  update public.ai_calls
  set status = p_status,
      input_tokens = p_input_tokens,
      cache_read_tokens = p_cache_read_tokens,
      cache_write_tokens = p_cache_write_tokens,
      output_tokens = p_output_tokens,
      cost_usd = p_cost_usd,
      latency_ms = p_latency_ms,
      error_code = p_error_code,
      finished_at = now()
  where id = p_id and status = 'reserved'
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- PUBLIC execute is revoked by default (20261117130000_default_privileges.sql); grant explicitly, service_role only.
revoke all on function public.ai_month_spend(uuid) from public, anon, authenticated;
grant execute on function public.ai_month_spend(uuid) to service_role;
revoke all on function public.reserve_ai_call(uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, integer, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_call(uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, integer, integer) to service_role;
revoke all on function public.finish_ai_call(uuid, text, integer, integer, integer, integer, numeric, integer, text) from public, anon, authenticated;
grant execute on function public.finish_ai_call(uuid, text, integer, integer, integer, integer, numeric, integer, text) to service_role;
