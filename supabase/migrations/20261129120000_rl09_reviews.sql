-- RL-09: Ana's review of a pull request. One row per (ticket_run, head commit): created when a green/red grade run arrives,
-- filled in later by the review worker. Only the server (service_role) writes; the student reads own rows (reviews_select_own).
-- The table is empty at this point, so head_sha is added not null without a default.

alter table public.reviews add column head_sha text not null;                -- PR head commit the review is about
-- Same format as REAL_SHA in lib/tickets/handle-event.ts: lowercase hex, 40 chars (SHA-1) or 64 (SHA-256).
alter table public.reviews add constraint reviews_head_sha_format_check
  check (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$');
alter table public.reviews add constraint reviews_ticket_run_id_head_sha_key unique (ticket_run_id, head_sha);
alter table public.reviews add column grade_run_id bigint;                   -- grade run (id, attempt) that last set verdict/block_reason
alter table public.reviews add column grade_run_attempt integer;             -- same pair as ticket_runs.last_run_id / last_run_attempt
alter table public.reviews add constraint reviews_grade_run_pair_check
  check ((grade_run_id is null) = (grade_run_attempt is null));            -- the pair is set together or not at all
alter table public.reviews add column status text not null default 'pending' check (status in ('pending', 'done'));
-- null = no AI review is due (red grade, block_reason, PR by Kai); otherwise how the AI part ended.
alter table public.reviews add column ai_outcome text
  check (ai_outcome in ('ok', 'reused', 'limit', 'budget', 'error', 'too_large', 'stub'));
alter table public.reviews add column diff_hash text;                        -- hash of the reviewed diff, to reuse a past review
alter table public.reviews add column reused_from uuid references public.reviews(id) on delete set null;
alter table public.reviews alter column comment drop not null;               -- no text until the worker finishes
alter table public.reviews add column github_review_id bigint;               -- review posted on GitHub; set once, prevents a double post
alter table public.reviews add column ai_call_id uuid references public.ai_calls(id) on delete set null;
alter table public.reviews add column attempts integer not null default 0;   -- worker claims since the last grade update
alter table public.reviews add column lease_until timestamptz;               -- worker lease: a live claim blocks other workers until then
alter table public.reviews add column lease_token uuid;                      -- identifies the current claim
alter table public.reviews add column updated_at timestamptz not null default now();

-- Find a past review of the same diff in the same ticket run (reuse instead of a new AI call).
create index reviews_ticket_run_diff_hash_idx on public.reviews (ticket_run_id, diff_hash) where diff_hash is not null;
-- Reconcile pending reviews whose worker died: expired or empty lease.
create index reviews_pending_lease_idx on public.reviews (lease_until) where status = 'pending';

-- Creates the review for (ticket_run, head_sha) or moves it to a newer grade run. Returns the current row either way.
-- Applies only if (p_grade_run_id, p_grade_run_attempt) is strictly greater than the stored pair (a stored null is smaller);
-- a redelivery or an older run changes nothing. An update resets the claim (lease, attempts) and sets status = p_status;
-- github_review_id, comment, diff_hash and ai_* are left alone. Raises if the ticket run is not the user's.
-- security invoker: runs with the rights of service_role.
create function public.review_upsert_for_grade(
  p_user_id uuid,
  p_ticket_run_id uuid,
  p_head_sha text,
  p_grade_run_id bigint,
  p_grade_run_attempt integer,
  p_verdict text,
  p_block_reason text,
  p_status text
) returns public.reviews
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.reviews;
begin
  if p_status is null or p_status not in ('pending', 'done') then
    raise exception 'review_upsert_for_grade: bad status' using errcode = 'check_violation';
  end if;
  if p_grade_run_id is null or p_grade_run_attempt is null then
    raise exception 'review_upsert_for_grade: grade run is required' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.ticket_runs t where t.id = p_ticket_run_id and t.user_id = p_user_id) then
    raise exception 'review_upsert_for_grade: ticket run does not belong to the user' using errcode = 'foreign_key_violation';
  end if;

  insert into public.reviews as r (
    user_id, ticket_run_id, head_sha, grade_run_id, grade_run_attempt, verdict, block_reason, status
  )
  values (
    p_user_id, p_ticket_run_id, p_head_sha, p_grade_run_id, p_grade_run_attempt, p_verdict, p_block_reason, p_status
  )
  on conflict (ticket_run_id, head_sha) do update
  set verdict = excluded.verdict,
      block_reason = excluded.block_reason,
      grade_run_id = excluded.grade_run_id,
      grade_run_attempt = excluded.grade_run_attempt,
      status = excluded.status,
      lease_until = null,
      lease_token = null,
      attempts = 0,
      updated_at = now()
  where (excluded.grade_run_id, excluded.grade_run_attempt)
      > (coalesce(r.grade_run_id, -1), coalesce(r.grade_run_attempt, -1))
  returning * into v_row;

  if v_row.id is null then
    select * into v_row from public.reviews r
    where r.ticket_run_id = p_ticket_run_id and r.head_sha = p_head_sha;
  end if;
  return v_row;
end;
$$;

-- Atomically takes the lease on a pending review. Returns the row if claimed, no rows if it is done, missing or leased by a live worker.
-- p_lease_seconds must be 1..3600.
create function public.claim_review(p_id uuid, p_lease_seconds integer)
returns setof public.reviews
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 3600 then
    raise exception 'claim_review: bad lease' using errcode = 'check_violation';
  end if;
  return query
  update public.reviews r
  set lease_until = now() + make_interval(secs => p_lease_seconds),
      lease_token = gen_random_uuid(),
      attempts = r.attempts + 1,
      updated_at = now()
  where r.id = p_id
    and r.status = 'pending'
    and (r.lease_until is null or r.lease_until < now())
  returning r.*;
end;
$$;

-- reserve_ai_call: same signature and body as in 20261127120000_rl12_ai_calls.sql; the only change is the per-ticket count.
-- For purpose 'review' a failed call that was still billed (status 'error' and cost_usd > 0) also uses up a review,
-- so a provider that bills and then fails cannot be retried without limit. Chat is counted as before.
create or replace function public.reserve_ai_call(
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
      and (
        c.status = 'ok'
        or (c.status = 'reserved' and c.created_at > now() - make_interval(mins => p_stale_minutes))
        or (p_purpose = 'review' and c.status = 'error' and coalesce(c.cost_usd, 0) > 0)
      );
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

-- Service role only (PUBLIC execute is revoked by default, 20261117130000_default_privileges.sql). Repeated for the replaced function.
revoke all on function public.review_upsert_for_grade(uuid, uuid, text, bigint, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.review_upsert_for_grade(uuid, uuid, text, bigint, integer, text, text, text) to service_role;
revoke all on function public.claim_review(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_review(uuid, integer) to service_role;
revoke all on function public.reserve_ai_call(uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, integer, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_call(uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, integer, integer) to service_role;
