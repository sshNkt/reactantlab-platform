-- RL-23: the ticket prefix (SLOT for Slotly) lives in the project data, not in code.
-- It is used to read ticket codes from branch names and PR titles: `<prefix>-NNN-…`, `<PREFIX>-NNN`.
-- projects stays closed to anon and authenticated (RLS on, no grants, no policies); the column is read only
-- from the server with the secret key, so no privileges change here.

alter table public.projects add column ticket_prefix text;

update public.projects set ticket_prefix = 'SLOT' where id = '00000000-0000-4000-8000-000000000001';

alter table public.projects alter column ticket_prefix set not null;
alter table public.projects
  add constraint projects_ticket_prefix_format check (ticket_prefix ~ '^[A-Z][A-Z0-9]{1,9}$');

-- RL-23: the AI tip of a ticket is a ticket field (texts come with RL-02; empty until then).
-- tickets stays closed to anon and authenticated (RLS on, no policies); the column is read from the server with the
-- secret key, so no privileges change here.
alter table public.tickets add column ai_tip text;
