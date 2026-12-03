# Periodic reconcile: schedule (Supabase pg_cron + pg_net)

Not a migration, nothing here is applied automatically. Enable it **after the deploy to Vercel (task RL-20)**: the job calls the public
route `POST /api/cron/reconcile`, and the production domain and `CRON_SECRET` must exist first.

Why not Vercel Cron: the sweep runs every 5 minutes, which is more often than the plan allows. The database calls the route itself.

## What the route does

`POST https://<domain>/api/cron/reconcile` with `Authorization: Bearer <CRON_SECRET>`.

| Answer | Meaning |
| --- | --- |
| 202 `{accepted: true}` | secret is right; the sweep runs after the response (Next.js `after`), counters go to the server log in one line |
| 401 | missing or wrong header |
| 503 | `CRON_SECRET` is not set on the server; nothing ran |

Before the sweep the route finishes unfinished account deletions (RL-16): users whose deletion was confirmed more than 10 minutes ago, at most 5 per call and 30 s,
then blanks the payloads of `github_events` that no live run needs. While GitHub is paused (RL-25) only deletions without a repository and the blanking run.
Until this schedule is enabled (RL-20) nothing finishes them by itself: the owner can call the route by hand.

One sweep takes at most 50 active sprint runs (never reconciled first, then the least recently reconciled) within a 45 s budget.
Each run is reconciled by its id through the same `reconcile` as the screens, so the 60 s throttle per run still applies.
The answer is immediate because pg_net cuts a request after `timeout_milliseconds` (default 2000), while a sweep can take up to 45 s.

## 1. Secret

Generate a long random value (for example `openssl rand -base64 32`) and set it as `CRON_SECRET` in the Vercel project
environment variables (Production). Redeploy so the route sees it. Do not paste the value into chats, tickets or this file.
The route compares the secret after `.trim()`, so put it into Vault without a trailing newline or spaces (or the header will not match what Vercel holds).

## 2. Extensions and the secret in Vault (SQL editor of the Supabase project)

```sql
create extension pg_net with schema "extensions";   -- or Dashboard > Database > Extensions

-- Placeholder: replace it with the real CRON_SECRET only in the SQL editor, never commit it.
select vault.create_secret('<CRON_SECRET value>', 'reconcile_cron_secret', 'Bearer token of POST /api/cron/reconcile');
```

- pg_cron: the Supabase Cron page describes enabling it in Dashboard > Integrations > Cron; a SQL `create extension` for pg_cron is not shown there, so enable it in the Dashboard.
- `vault.create_secret(secret, name, description)`: name and description are optional (Vault page); the example above passes both.
- The names `reconcile_cron_secret` and `reconcile-sprints` are our choice.

## 3. Schedule every 5 minutes

Pattern from "Scheduling Edge Functions" (`cron.schedule` + `net.http_post` + `vault.decrypted_secrets`):

```sql
select cron.schedule(
  'reconcile-sprints',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://<domain>/api/cron/reconcile',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'reconcile_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  ) as request_id;
  $$
);
```

`net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{"Content-Type": "application/json"}', timeout_milliseconds int default 2000) returns bigint`
is asynchronous: the job only queues the call. The route answers 202 at once, so 10000 ms is a generous margin (the default 2000 would be tight on a cold start).
The Supabase docs name no maximum for `timeout_milliseconds`.

**Security warning (from the Scheduling Edge Functions page):** pg_net keeps the decrypted header in `net.http_request_queue` until the request
is sent, and any role that can log in can read it. Do not give login roles to people or services who must not see `CRON_SECRET`, and rotate the secret if in doubt.

A job must not run longer than 10 minutes (Cron page); ours finishes in milliseconds.

## 4. Check that it works

```sql
select jobid, jobname, schedule, active from cron.job where jobname = 'reconcile-sprints';

-- the last runs of the job itself (it only queues the HTTP call)
select status, return_message, start_time, end_time
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'reconcile-sprints')
order by start_time desc limit 10;

-- the answers of the route; columns: id, status_code, content_type, headers, content, timed_out, error_msg, created.
-- Kept 6 hours by default (setting pg_net.ttl).
select id, status_code, timed_out, error_msg, content, created
from net._http_response order by created desc limit 10;
```

Expected: `status_code = 202`, content `{"accepted":true}`. The sweep counters are in the Vercel function log
(`[cron] sweep checked=… reconciled=… skipped=… failed=…`). 401 = the secret in Vault differs from `CRON_SECRET`; 503 = `CRON_SECRET` is missing on Vercel.

## 5. Turn off, change the secret

```sql
-- off. `cron.unschedule` is standard pg_cron; the Supabase pages above do not describe it: check it in Dashboard > Integrations > Cron
-- (the job can be removed or paused there as well).
select cron.unschedule('reconcile-sprints');

-- change the secret: set the new CRON_SECRET on Vercel, redeploy, then update Vault.
-- The Vault page shows vault.update_secret with all four arguments, optionality is not described, so pass all four.
select id from vault.secrets where name = 'reconcile_cron_secret';
select vault.update_secret('<id from the query above>', '<new CRON_SECRET value>', 'reconcile_cron_secret', 'Bearer token of POST /api/cron/reconcile');
```

Between the redeploy and the Vault update the job gets 401 once or twice; that is harmless (the screens still reconcile on open).

## Documentation

- Cron: https://supabase.com/docs/guides/cron
- pg_net: https://supabase.com/docs/guides/database/extensions/pg_net
- Vault: https://supabase.com/docs/guides/database/vault
- Scheduling Edge Functions (same `cron.schedule` + `net.http_post` + Vault pattern, and the `net.http_request_queue` warning): https://supabase.com/docs/guides/functions/schedule-functions
- Route: `app/api/cron/reconcile/route.ts`; local call of the route: `scripts/reconcile-all.ts` (needs your own server; the port comes from `PORT`, default 3100, e.g. `PORT=3200 node scripts/reconcile-all.ts` if 3100 is busy)
