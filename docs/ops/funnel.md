# Beta funnel and access (RL-18)

The repository is public. Everything below uses placeholders: `<login>` is a GitHub login, `<telegram>` a Telegram nickname. Real logins, nicknames and the group link are never written here, in a migration or in a commit; the owner types them into the Supabase SQL editor only.

All queries and commands run in the Supabase SQL editor (role `postgres`). The funnel view and the owner functions are in the `private` schema: the API does not serve them, and `anon`, `authenticated` and the browser cannot reach them.

## How the funnel works

The funnel is eight steps of the first sprint, collected per student in the view `private.funnel_users` (one row per user). Nothing new is written during the ticket loop: every time already exists in the database.

| # | Step | Column | Where the time comes from |
| --- | --- | --- | --- |
| 1 | Signed in | `signed_in_at` | `users.created_at` (first sign-in) |
| 2 | Started sprint 1 | `s1_started_at` | `sprint_runs.created_at` of sprint 1, only a run with a repository (`repo_id is not null`) |
| 3 | Accepted the invitation | `s1_joined_at` | first feed row `activity.kind = 'joined'` |
| 4 | First push | `s1_pushed_at` | earliest `ticket_runs.branch_pushed_at` of the sprint (the first push of a ticket branch, even without commits) |
| 5 | First pull request | `s1_pr_opened_at` | first feed row `pr_opened` (the student's PR; Kai's PR is `kai_pr_opened` and is not counted) |
| 6 | First green tests | `s1_green_tests_at` | first feed row `tests_result` with `params.status = 'passed'`, or without a `status` key (the platform writes it that way when a merged PR is counted as passed) |
| 7 | First merge | `s1_merged_at` | earliest `ticket_runs.merged_at` of the sprint |
| 8 | Sprint 1 finished | `s1_completed_at` | `sprint_runs.completed_at` |

Also in the view: `s1_first_ticket_pushed_at` (`branch_pushed_at` of the first ticket only), `s2_started_at` and `s2_completed_at` (sprint 2), `access_opened_at` (the time access was first opened, written by a trigger when `access_status` becomes `active`), `wave` (from the invitation the user took, through `beta_access.used_by`) and `deletion_started_at`.

Decision about "first push": the funnel step and the median "sign-in to first push" use the earliest push of any ticket of the sprint (`s1_pushed_at`). Tickets open one after another, so it normally equals the first ticket's push (`s1_first_ticket_pushed_at`); the criterion "started the first ticket" uses the first ticket's column.

### Caveats

- A user who deleted the account is gone from the funnel completely (the whole history is deleted with the account, RL-16). Accounts that are being deleted still have a row with `deletion_started_at`; every query below filters them out.
- The "invitation" step can be empty: when GitHub answers "already a member", the platform writes no `joined` row. Do not treat an empty step 3 as "did not accept"; a push or a PR proves that the access works.
- Steps 3 to 6 and 8 are the platform's time (when it noticed the event through the webhook or reconcile, not the click or the commit). Step 7 (`merged_at`) is GitHub's time.
- `merged_at` is GitHub's time. The transition "green tests to merge" can be negative (the merge time comes from GitHub, the tests time from the platform), so use medians, not averages, and read a negative value as "about at once".
- Existing `active` users from before RL-18 have an empty `access_opened_at` (nobody knows when they were opened) and an empty `wave`.
- If `private.beta_add_invitee` runs at the very moment the same login signs in for the first time, the invitation can stay free while the user is `waiting`; fix it with "Open access for a tester who is already signed in" below (it binds the row too).
- `private.beta_add_invitee` finds the account by the login stored in `users`, and that login is refreshed only at sign-in, so it can be out of date (the tester renamed the account on GitHub). When `opened = true` for a login you did not expect, compare `github_id` of the opened account with the person before you trust it (the check query in "Open access for a tester who is already signed in").
- The steps are counted independently: a user can have a push without a recorded invitation, so the counts need not fall step by step.

## Funnel by steps

Change `wave = 1` to the wave you need; remove the line for all waves; `wave is null` shows users without an invitation (the owner, test accounts).

```sql
select
  count(*)                    as signed_in,
  count(s1_started_at)        as started_sprint_1,
  count(s1_joined_at)         as accepted_invitation,
  count(s1_pushed_at)         as first_push,
  count(s1_pr_opened_at)      as first_pr,
  count(s1_green_tests_at)    as first_green_tests,
  count(s1_merged_at)         as first_merge,
  count(s1_completed_at)      as finished_sprint_1,
  count(s2_started_at)        as started_sprint_2
from private.funnel_users
where deletion_started_at is null
  and wave = 1;
```

## Medians of the transitions

`greatest` skips empty values, so a user without `access_opened_at` is counted from the sign-in. The median "sign-in to first push" starts at the later of the sign-in and the opening of access: the time spent waiting for access must not count.

```sql
select
  count(*) filter (where s1_pushed_at is not null)
    as users_with_push,
  percentile_cont(0.5) within group (order by s1_pushed_at - greatest(signed_in_at, access_opened_at))
    as sign_in_to_first_push,
  percentile_cont(0.5) within group (order by s1_started_at - greatest(signed_in_at, access_opened_at))
    as sign_in_to_start,
  percentile_cont(0.5) within group (order by s1_pushed_at - s1_started_at)
    as start_to_first_push,
  percentile_cont(0.5) within group (order by s1_pr_opened_at - s1_pushed_at)
    as push_to_pr,
  percentile_cont(0.5) within group (order by s1_green_tests_at - s1_pr_opened_at)
    as pr_to_green_tests,
  percentile_cont(0.5) within group (order by s1_merged_at - s1_green_tests_at)
    as green_tests_to_merge,
  percentile_cont(0.5) within group (order by s1_completed_at - s1_started_at)
    as sprint_1_duration
from private.funnel_users
where deletion_started_at is null
  and wave = 1;
```

A median ignores users for whom one of the two times is empty. For the first column the pair is (`s1_pushed_at`, start of waiting).

## Stuck for more than N days

Last step reached and the time of the user's last event in the feed; change `3` to N. Users who finished sprint 1 are excluded. After the first merge the view does not show progress on tickets 2 to 6, so "last event" comes from the feed (any kind).

```sql
select
  f.github_login,
  f.wave,
  case
    when f.s1_merged_at is not null     then 'first merge'
    when f.s1_green_tests_at is not null then 'green tests'
    when f.s1_pr_opened_at is not null   then 'pull request'
    when f.s1_pushed_at is not null      then 'push'
    when f.s1_joined_at is not null      then 'accepted invitation'
    when f.s1_started_at is not null     then 'started sprint 1'
    when f.access_opened_at is not null  then 'access opened'
    else 'signed in'
  end as last_step,
  last_event.at as last_event_at,
  now() - coalesce(last_event.at, f.s1_started_at, f.access_opened_at, f.signed_in_at) as idle
from private.funnel_users f
left join lateral (
  select max(a.created_at) as at from public.activity a where a.user_id = f.user_id
) last_event on true
where f.deletion_started_at is null
  and f.s1_completed_at is null
  and f.wave = 1
  and now() - coalesce(last_event.at, f.s1_started_at, f.access_opened_at, f.signed_in_at) > interval '3 days'
order by idle desc;
```

## Four measurable beta criteria

From the plan ("Beta works if"). The fifth criterion (an expert judges the AI review on 10 reference PRs) is not measured from the database, and "reach a merged PR without help in person" is measured only as "reached a merge": help in person is not recorded.

```sql
select
  -- 1. finished sprint 1 (target: 20)
  count(s1_completed_at) as finished_sprint_1,

  -- 2. of those who started the first ticket (first push of the first ticket), the share that reached a merge (target: at least half)
  count(s1_first_ticket_pushed_at) as started_first_ticket,
  count(s1_started_at) as started_project,
  round(100.0 * count(s1_first_ticket_pushed_at) / nullif(count(s1_started_at), 0), 1) as started_first_ticket_pct_of_project,
  count(s1_merged_at) filter (where s1_first_ticket_pushed_at is not null) as reached_merge,
  round(100.0 * count(s1_merged_at) filter (where s1_first_ticket_pushed_at is not null)
        / nullif(count(s1_first_ticket_pushed_at), 0), 1) as reached_merge_pct_of_started_first_ticket,

  -- 3. median from sign-in (or opening of access, whichever is later) to the first push (target: up to 15 minutes)
  percentile_cont(0.5) within group (order by s1_pushed_at - greatest(signed_in_at, access_opened_at)) as median_sign_in_to_first_push,

  -- 4. of those who finished sprint 1, the share that started sprint 2 (target: more than half)
  count(s2_started_at) filter (where s1_completed_at is not null) as finished_1_and_started_2,
  round(100.0 * count(s2_started_at) filter (where s1_completed_at is not null)
        / nullif(count(s1_completed_at), 0), 1) as started_2_pct_of_finished_1
from private.funnel_users
where deletion_started_at is null
  and wave is not null;
```

`wave is not null` keeps only invited testers (not the owner or test accounts); add `and wave = 1` for one wave.

## Commands for the owner

### Add the invited testers of a wave

The login is trimmed and lower-cased; a leading `@` is refused by the table. `wave` is a number (`1` is the wave of 11 January 2027, `2` of 18 January 2027). `<telegram>` is the contact (personal data): it is read by the owner only and is never logged.

```sql
select private.beta_add_invitee(v.login, 1, v.contact, null)
from (values
  ('<login>', '<telegram>'),
  ('<login>', '<telegram>')
) as v(login, contact);
```

The answer for each row has `opened`, `attached` and `reason`: if the tester signed in before being added and has exactly one live account, a `waiting` account is opened at once (`opened = true`) and the row is marked as used by it; an `active` account only gets the mark (`attached = true`). If the same login belongs to more than one account, nothing is opened: decide by hand. If that account already holds another used invitation (the tester signed in as login A and renamed to B), a `waiting` account is still opened, but the new row is deleted again, not left free: `attached = false`, `reason = 'user_already_has_invitation'` (one row per user, so the funnel shows one row per student; the `wave` is the one of the first row). A free row would let the tester delete the account and sign in again as the new login with access, while a returning user after deletion must be `waiting` (RL-16). Nothing is left in the list for that login. A second row for the same login fails on the unique key (use "invite again").

At the first sign-in of an invited login the platform takes the row (once) and the new user is `active`; any other login is `waiting`.

### See the list (without contacts)

```sql
select github_login, wave, created_at, used_at, used_by is not null as taken
from public.beta_access
order by wave, github_login;
```

### Open access for a tester who is already signed in

If the login is not in the list yet, add it with the command above (it opens the access and binds the row). Otherwise open it directly in three steps.

1. Check who the login is. The login in `users` is refreshed only at sign-in, so two accounts can match (an old name and a new owner of it); compare `github_id` with the person. Continue only if exactly one live account matches:

```sql
select id, github_id, github_login, access_status
from public.users
where lower(github_login) = lower('<login>') and deletion_started_at is null;
```

2. Open it; the trigger writes `access_opened_at` the first time:

```sql
update public.users
set access_status = 'active'
where lower(github_login) = lower('<login>') and deletion_started_at is null;
```

3. Bind the free invitation row to the account. Without it the row stays free (the tester could delete the account and sign in again as `active`) and the tester has no `wave`, so he drops out of the beta criteria:

```sql
update public.beta_access
set used_at = now(),
    used_by = (select id from public.users where lower(github_login) = lower('<login>') and deletion_started_at is null)
where github_login = lower('<login>') and used_at is null;
```

It changes 0 rows if the login has no free row (add it first) and fails with a unique-key error if that account already holds another used row (one row per user: it was bound under an earlier login). In that case nothing is changed by this step; the account keeps the wave of its first row, and the free row for the new login should be deleted (see "Unused rows"). It cannot break the check "`used_at` and `used_by` together": both are set in one statement, and a subquery that finds no account would fail the check, not write half a row.

Control: free rows whose login already belongs to a live account (should be empty after the wave is opened):

```sql
select b.github_login, b.wave, u.id as user_id, u.access_status
from public.beta_access b
join public.users u on lower(u.github_login) = b.github_login and u.deletion_started_at is null
where b.used_at is null;
```

### Invite again

Frees a used row (`used_at` and `used_by` become empty). It does not change the user. A row disappears together with the account (deleting the account deletes the row): for a person who deleted the account, add the login again with "Add the invited testers"; a new sign-in is `waiting` unless the row is free.

```sql
select private.beta_reinvite('<login>');
```

### Close access

```sql
update public.users
set access_status = 'waiting'
where lower(github_login) = lower('<login>') and deletion_started_at is null;
```

Run the check `select` from "Open access for a tester who is already signed in" first.

What this does (the owner's decision for the beta, 05.12.2026): `access_status` is checked only when the student starts the project (`lib/projects/start-project.ts`) and when the invitation is sent again (`lib/projects/resend-invite.ts`). A student who already started the project keeps working after the status goes back to `waiting`: the screens, the webhook and reconcile, the tests and the review by Ana, the chat with Kai, the standups, the retro and starting sprint 2 do not check the status. So "close access" only stops starting a project and sending the invitation again. Real shut-off of a started project is a separate task if it is needed. Opening the access again (`active`) does not change `access_opened_at`: it keeps the first time.

### Unused rows

After each wave look at the rows nobody took and delete the extra ones. A typo in a login is an open invitation for whoever registers that login:

```sql
select github_login, wave, created_at from public.beta_access where used_at is null order by wave, github_login;
```

Delete one unused row (a used row goes away with the account; to free it use "Invite again"):

```sql
delete from public.beta_access where github_login = '<login>' and used_at is null;
```

### After the beta: delete unused rows

An unused row holds a login and maybe a Telegram nickname, and both are personal data. Delete the unused rows whole, not only the contact:

```sql
delete from public.beta_access
where used_at is null;
```

Used rows go away together with the account; used rows of living accounts keep the contact until you clear it (`update public.beta_access set contact = null where contact is not null;`).
