-- RL-09 step 6: why a review row was closed without Ana's review (screen and Home), and the feed kind "Ana approved SLOT-NNN".
-- Only the server (service_role) writes reviews and activity; RLS and grants are as before (the new column is covered by the table grants).

-- null = an ordinary review. 'gave_up': the worker gave up after its last attempt; 'stale': the worker closed the row without an
-- approve because the target was no longer current (PR merged or closed, another head, ticket not in work);
-- 'kai_pr': a code_review ticket (the PR is Kai's), done at once, nothing for the bot to approve.
alter table public.reviews add column close_reason text;
alter table public.reviews add constraint reviews_close_reason_check
  check (close_reason is null or close_reason in ('gave_up', 'stale', 'kai_pr'));

-- Same function as in 20261129120000_rl09_reviews.sql (same signature, same rules: applies only to a strictly newer grade run,
-- a redelivery or an older run changes nothing, an update resets the claim). What is new: close_reason. A new grade run resets it
-- (to null, or to 'kai_pr' for a done approve of a code_review ticket). The grants of the old function stay (create or replace).
create or replace function public.review_upsert_for_grade(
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
  v_close text;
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

  v_close := case
    when p_status = 'done' and p_verdict = 'approve' and exists (
      select 1 from public.ticket_runs tr join public.tickets t on t.id = tr.ticket_id
      where tr.id = p_ticket_run_id and t.type = 'code_review'
    ) then 'kai_pr'
    else null
  end;

  insert into public.reviews as r (
    user_id, ticket_run_id, head_sha, grade_run_id, grade_run_attempt, verdict, block_reason, status, close_reason
  )
  values (
    p_user_id, p_ticket_run_id, p_head_sha, p_grade_run_id, p_grade_run_attempt, p_verdict, p_block_reason, p_status, v_close
  )
  on conflict (ticket_run_id, head_sha) do update
  set verdict = excluded.verdict,
      block_reason = excluded.block_reason,
      grade_run_id = excluded.grade_run_id,
      grade_run_attempt = excluded.grade_run_attempt,
      status = excluded.status,
      close_reason = excluded.close_reason,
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

-- Feed: "Ana approved SLOT-NNN" (params: ticket; dedupe key `review_approved:<github review id>`, written by the review worker).
-- The list is the one of 20261128120000_rl10_standups.sql plus the new kind; no other change.
-- Apply before the code that writes this kind is deployed (a row with an unknown kind is refused by the constraint).
alter table public.activity drop constraint activity_kind_check;
alter table public.activity
  add constraint activity_kind_check check (kind in (
    'sprint_started', 'joined', 'branch_pushed', 'pr_opened', 'kai_pr_opened', 'pr_not_linked',
    'tests_result', 'tests_build_failed', 'tests_no_report', 'tests_blocked',
    'merged', 'merged_unpassed', 'sprint_done', 'standup_posted', 'review_approved'
  ));
