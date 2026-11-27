-- RL-11: the three teammates. The personas table was created in init (20261117120000) but never filled, so team memory
-- (memories.persona_id) had nothing to point to and Kai's voice was always empty.
-- Names and roles: the landing / dashboard copy (lib/copy.ts: Ana · Tech Lead, Kai · Engineer, Noor · PM).
-- voice stays empty: the chat reads Kai's voice only when it is not empty (lib/chat/store.ts getKaiVoice), so Kai's prompt does not change.
-- Idempotent: fixed ids, upsert by id.

insert into public.personas (id, name, role, voice) values
  ('00000000-0000-4000-8000-000000000301', 'Ana',  'Tech Lead', ''),
  ('00000000-0000-4000-8000-000000000302', 'Kai',  'Engineer',  ''),
  ('00000000-0000-4000-8000-000000000303', 'Noor', 'PM',        '')
on conflict (id) do update
  set name = excluded.name,
      role = excluded.role;

-- The code finds a persona by name (lib/memory/store.ts, lib/chat/store.ts): one row per name.
create unique index personas_name_key on public.personas (name);
