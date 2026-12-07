# Deploy checklist: Vercel (RL-20)

This is the checklist as it actually went on 2026-12-07. Only variable names are written here, never values. `<domain>` is the production host (beta: `reactantlab-platform.vercel.app`); the origin is `https://<domain>`, without a trailing slash and without a path.

Everything below is done by the owner in the Vercel, Supabase and GitHub dashboards. Do not paste secret values into chats, tickets, commits or this file.

## 1. Vercel environment variables

Project > Settings > Environment Variables.

| Variable | Environments | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Production, Preview | browser-visible; Vercel warns about the public prefix, which is expected ("Config" is the variable type the Vercel form offers for values with a public prefix) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Production, Preview | same as above; Preview needs them or a PR build can fail |
| `SUPABASE_SECRET_KEY` | Production | server only |
| `SITE_URL` | Production | `https://<domain>`: origin only, no trailing slash, no path (the code rejects anything else) |
| `GITHUB_APP_ID` | Production | |
| `GITHUB_APP_INSTALLATION_ID` | Production | |
| `GITHUB_ORG` | Production | |
| `GITHUB_APP_PRIVATE_KEY` | Production | the **content** of the PEM (not a path). Do not set `GITHUB_APP_PRIVATE_KEY_PATH` on Vercel: there is no key file there |
| `GITHUB_WEBHOOK_SECRET` | Production | the same value as the Webhook secret of the GitHub App (section 5) |
| `ANTHROPIC_API_KEY` | Production | without it the chat with Kai is hidden and reviews are approved by the tests alone (an `error` line in the log) |
| `CRON_SECRET` | Production | the same value goes into Supabase Vault (section 6) |
| `BETA_TELEGRAM_URL` | Production | optional: `https://t.me/...`; without it the waiting screen shows no link |

Server secrets are Production only, so a preview deployment has no secret key and no GitHub App: it reaches the production database only through the publishable key, under RLS, like the browser.

Do **not** set on Vercel (local only): `GITHUB_APP_PRIVATE_KEY_PATH` (local fallback for the key file), `WEBHOOK_PROXY_URL` (smee, used by `scripts/`), `GITHUB_TEST_USER` (`scripts/`), `ANALYZE` (`next.config.ts`, bundle analyzer). The GitHub OAuth Client ID and Secret are not Vercel variables: they live in the GitHub provider of Supabase.

Production secrets are new values, not the local ones. Generate the webhook and cron secrets in a separate terminal:

```
openssl rand -hex 32
```

`NEXT_PUBLIC_*` values are embedded at build time. After any change of variables: Redeploy the production deployment **without the build cache**.

## 2. Function Region and duration

Settings > Functions. The function region must be the same as the Supabase database region. The beta database is West EU (Ireland), so the region is `dub1`. With the default `iad1` the Home screen opened in 5-7 s; after the move to `dub1` it opens in about 1 s.

Duration is not set in the dashboard: the routes set `maxDuration` themselves, `app/api/cron/reconcile/route.ts` (150 s) and `app/api/github/webhook/route.ts` (120 s). If a deployment fails or a function is cut earlier than its `maxDuration`, check the duration limit of the plan in the Vercel function settings.

## 3. Supabase Auth: URL Configuration

Authentication > URL Configuration.

- Site URL: `https://<domain>`. The field has its own Save button; an unsaved Site URL sends the user back to localhost after sign-in.
- Redirect URLs: `https://<domain>/auth/callback` and `http://localhost:3000/auth/callback`.

Providers (Authentication, the sign-in providers section): GitHub only; the OAuth callback of the GitHub OAuth app (the Supabase `.../auth/v1/callback` address) does not change.

Check: open `https://<domain>/login`, sign in with a test account, land on `/app` (or the waiting screen).

| Symptom | Cause |
| --- | --- |
| return to `localhost:3000/auth/callback?code=...` (from the code: `redirectTo` is `SITE_URL` + `/auth/callback`) | wrong `SITE_URL` on Vercel (or no redeploy after changing it) |
| return to localhost after sign-in (observed 07.12.2026: Site URL was not saved and stayed `http://localhost:3000`) | check that Site URL is saved and Redirect URLs contain `https://<domain>/auth/callback` |
| loop `/app` <-> `/login` | a migration is not applied, or `SUPABASE_SECRET_KEY` is wrong |

## 4. Installation token

On production, as a test account, press Start project. A repository is created from the template and an invitation arrives. An error here means `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` or `GITHUB_ORG`.

## 5. GitHub App: webhook

Organization settings > Developer settings > GitHub Apps > Edit on the app.

- General tab: Webhook URL `https://<domain>/api/github/webhook`; Webhook secret: the value of `GITHUB_WEBHOOK_SECRET`; Active; SSL verification on.
- Permissions & events tab, Subscribe to events: `push`, `pull_request`, `pull_request_review`, `workflow_run`, `member`. These are the events the handler processes (`HANDLED_EVENTS` in `lib/github/webhook.ts`); any other event is accepted and ignored.
- Advanced tab > Recent Deliveries: after the first event the answer is 200.

| Answer of the route | Meaning |
| --- | --- |
| 401 `invalid signature` | the secret in the GitHub App differs from `GITHUB_WEBHOOK_SECRET` |
| 500 `not configured` | `GITHUB_WEBHOOK_SECRET` is not set on Vercel, or no redeploy after setting it |

The App has one Webhook URL. After the move to Vercel the local server (smee) gets no events; the screens catch up through the reconcile (up to about 1.5-2 minutes). The local server and production share one database, so locally use test accounts only.

## 6. Reconcile schedule

Follow `docs/ops/reconcile-schedule.md` (pg_cron + pg_net every 5 minutes, `CRON_SECRET` in Vault). It is a **blocker before the first students**: without it a review whose worker died hangs, unfinished account deletions are not completed, and the payload cleanup of `github_events` does not run.

## 7. End-to-end check and queries

With a test account: sign in, Start project, accept the invitation, push to the ticket branch, open a PR, grade, result on the ticket page, Ana's review, merge.

After the first push (also checks that the head of the branch is recorded):

```sql
select id, ticket_id, branch_pushed_at, branch_obs from public.ticket_runs order by branch_pushed_at desc nulls last limit 3;
```

The top row has a fresh `branch_pushed_at` and an entry for this branch with the commit SHA in `branch_obs`; Recent Deliveries shows a `push` delivery with a 2xx answer from the new address.

Funnel: queries in `docs/ops/funnel.md`.

Payload cleanup (expected: 0):

```sql
select count(*) from public.github_events where payload <> '{}'::jsonb and received_at < now() - interval '30 days';
```

## 8. Daily checks during the beta

No code, no alert channel: one query a day plus log filters in Vercel (Project > Logs).

**a) Account deletions that need the owner.** The deletion stopped because the repository did not match the user's run; the cron does not retry it.

```sql
select id, deletion_needs_owner_at from public.users where deletion_needs_owner_at is not null order by deletion_needs_owner_at;
```

Expected: no rows. No contacts are selected; the owner decides by `id`.

**b) Log lines** (search the text in the Vercel runtime logs):

| Text | Meaning |
| --- | --- |
| `review drain skipped` | the full line is `[cron] review drain skipped: not enough time left, the next sweep takes the reviews`. One occurrence is fine; several sweeps in a row mean reviews pile up in `pending` |
| `[ai] budget warning` | the full line is `[ai] budget warning spend_usd=... limit_usd=... threshold=...`; written once when the month's global AI spend crosses 80 % of the limit (`BUDGET_WARN_RATIO` in `lib/ai/config.ts`) |
| `[account] deletion needs owner` | the full line is `[account] deletion needs owner reason=...`; a deletion stopped, see query a) |
| `[cron] sweep` | counters of every sweep: `[cron] sweep checked=... reconciled=... skipped=... failed=...`; also `[cron] sweep skipped: GitHub paused after the rate limit` |

## 9. Migrations

The order of applying migrations (before the merge or after the deploy, and the commands with `--remote`) is rule 5 in `CLAUDE.md`; it is not repeated here.

## Documentation

- Vercel environment variables: https://vercel.com/docs/environment-variables
- Vercel redeploy: https://vercel.com/docs/deployments/managing-deployments
- Vercel function region: https://vercel.com/docs/functions/configuring-functions/region
- Vercel runtime logs: https://vercel.com/docs/logs/runtime
- Supabase redirect URLs: https://supabase.com/docs/guides/auth/redirect-urls
- GitHub App webhooks: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/using-webhooks-with-github-apps
- GitHub, viewing webhook deliveries: https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries
- Reconcile schedule and its Supabase links: `docs/ops/reconcile-schedule.md`
