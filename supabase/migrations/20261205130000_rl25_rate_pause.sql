-- RL-25 (part 2): the pause after the GitHub rate limit, kept in the database so that every instance (cron, webhook, screens) sees it.
-- https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
--
-- One row (`id boolean primary key check (id)`), created here. RLS is on with no policies and the table is revoked from the client
-- roles: only the two functions below (service_role) reach it. All time is the time of the database.
--   github_rate_pause_get()          -> paused_until if it is in the future, else null
--   github_rate_pause_set(p_seconds) -> paused_until = greatest(paused_until, now() + least(p_seconds, 3600) seconds); the new value.
--     The pause only moves FORWARD (a shorter wait never shortens a longer one) and never exceeds one hour from now. No wait given
--     (null) or not positive: 60 seconds, the documented minimum when GitHub does not say.
-- Style as in 20261119120000: security invoker, empty search_path, execute only for service_role.

create table public.github_rate_pause (
  id boolean primary key default true check (id),
  paused_until timestamptz
);
alter table public.github_rate_pause enable row level security;
revoke all on table public.github_rate_pause from public, anon, authenticated;
insert into public.github_rate_pause (id) values (true);

create function public.github_rate_pause_get() returns timestamptz
language sql
security invoker
set search_path = ''
as $$
  select paused_until from public.github_rate_pause where id and paused_until > now();
$$;

create function public.github_rate_pause_set(p_seconds integer default null) returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_until timestamptz;
begin
  -- insert ... on conflict: a missing row (deleted by hand) is created again, not a silent null
  insert into public.github_rate_pause as g (id, paused_until)
  values (true, now() + make_interval(secs => least(case when p_seconds is null or p_seconds < 1 then 60 else p_seconds end, 3600)))
  on conflict (id) do update
  set paused_until = greatest(coalesce(g.paused_until, now()), excluded.paused_until)
  returning g.paused_until into v_until;
  return v_until;
end;
$$;

revoke all on function public.github_rate_pause_get() from public, anon, authenticated;
revoke all on function public.github_rate_pause_set(integer) from public, anon, authenticated;
grant execute on function public.github_rate_pause_get() to service_role;
grant execute on function public.github_rate_pause_set(integer) to service_role;
