-- RL-30: the files of a ticket, for the block `diff_outside_ticket`. Masks (`*` = a name inside one folder, `**` = any depth); a file of the PR
-- that matches none of them is "outside the ticket", and the PR is blocked when MORE than `outside_limit` such files are in it.
-- null `scope_paths` = no such check (SLOT-202 is Kai's PR). Source of the values: "Контент тикетов.md", section "Файлы тикета для блокировки
-- diff_outside_ticket" (owner, 01.12.2026). Text of tickets changes only through a migration: to change a mask, add a new migration like this one.
-- Apply before the code that reads `tickets.scope_paths` and `tickets.outside_limit` is deployed.

alter table public.tickets add column scope_paths text[];
alter table public.tickets add column outside_limit integer not null default 3 check (outside_limit >= 0);

update public.tickets as t
set scope_paths = v.scope_paths, outside_limit = v.outside_limit
from (values
  ('SLOT-101', array['app/services/**', 'app/api/services/**', 'components/**', 'lib/*.ts'], 3),
  ('SLOT-102', array['app/book/**', 'app/api/availability/**', 'app/api/services/**', 'components/**', 'lib/*.ts'], 3),
  ('SLOT-103', array['app/book/**', 'app/bookings/**', 'app/api/bookings/**', 'components/**', 'lib/**', 'drizzle/**'], 3),
  ('SLOT-201', array['app/sign-in/**', 'app/sign-up/**', 'app/my-bookings/**', 'app/book/**', 'app/api/me/**', 'app/api/bookings/**', 'app/api/auth/**', 'components/**', 'lib/**', 'drizzle/**'], 3),
  ('SLOT-202', null::text[], 3),
  ('SLOT-203', array['app/my-bookings/**', 'app/api/bookings/**', 'app/api/availability/**', 'components/**', 'lib/**', 'drizzle/**'], 3)
) as v(code, scope_paths, outside_limit)
where t.code = v.code;
