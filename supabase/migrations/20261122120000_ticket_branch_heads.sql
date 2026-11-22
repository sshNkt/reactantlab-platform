-- RL-05 (repeat review, part D3): the branch reconcile compares the HEAD SHA of a branch with the one recorded for it
-- (ticket_runs.branch_heads, { "<branch>": "<sha>" }, column added in 20261119150000), not a commit date.
--
-- The record is updated by the push webhook and by the reconcile at the same time, for different branches of one ticket. A
-- read-modify-write in the application would lose one of the two writes, so the update is one statement:
--   branch_heads = branch_heads || jsonb_build_object(branch, sha)          (a push)
--   branch_heads = branch_heads - branch                                     (p_sha is null: the branch was deleted)
-- (jsonb operators: https://www.postgresql.org/docs/current/functions-json.html), evaluated by Postgres against the current row
-- version (under READ COMMITTED a concurrent update of the same row is waited for and re-read, https://www.postgresql.org/docs/current/transaction-iso.html).
-- Only if something changes: a push whose sha differs from the recorded one, a delete of a recorded branch. The answer {changed}
-- tells which. A deleted branch is forgotten so that the same branch created again at the same commit counts as a push.
-- Input check ('bad input'): a ticket run id, a branch name of 1..255 characters, and for a push a sha of a git object id
-- (40 hex characters, SHA-1; or 64, SHA-256): https://git-scm.com/docs/hash-function-transition
-- Style as in 20261119120000_ticket_transitions.sql: security invoker, empty search_path, execute only for service_role.
-- Apply before the code that calls it is deployed.

create function public.ticket_record_branch_head(p_ticket_run_id uuid, p_branch text, p_sha text) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_ticket_run_id is null
     or p_branch is null or char_length(p_branch) not between 1 and 255
     or (p_sha is not null and p_sha !~ '^[0-9a-f]{40}([0-9a-f]{24})?$') then
    raise exception 'ticket_record_branch_head: bad input';
  end if;
  if p_sha is null then
    update public.ticket_runs
       set branch_heads = branch_heads - p_branch
     where id = p_ticket_run_id
       and branch_heads ? p_branch;
  else
    update public.ticket_runs
       set branch_heads = branch_heads || jsonb_build_object(p_branch, p_sha)
     where id = p_ticket_run_id
       and (branch_heads ->> p_branch) is distinct from p_sha;
  end if;
  return jsonb_build_object('changed', found);
end;
$$;

revoke all on function public.ticket_record_branch_head(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ticket_record_branch_head(uuid, text, text) to service_role;
