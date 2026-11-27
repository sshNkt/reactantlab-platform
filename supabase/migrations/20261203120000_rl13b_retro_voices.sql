-- RL-13b: the retro writes one note of Noor (topic work_on_next, source `retro:<sprint run id>`) and the three teammates get their voice.
-- Apply before the code that writes the note is deployed (the old constraint refuses the source `retro:...`).

-- 1. memories.source: the list of RL-11 (20261201120000_rl11_memories.sql) plus `retro`. `not valid`: new and updated rows only, old rows are not checked.
alter table public.memories drop constraint memories_source_check;
alter table public.memories add constraint memories_source_check check (source ~ '^(review|block|merge|chat|retro):.+$') not valid;

-- 2. Voices (ТЗ дашборд, "Голоса персонажей", approved by the owner 27.11.2026). Rows exist since 20261202120000_rl11_personas.sql, found by name.
-- Only Kai's voice reaches a prompt (the chat reads it in lib/chat/store.ts getKaiVoice); Ana's is not wired into the review prompt, Noor has no AI.
update public.personas set voice = 'Calm and direct. Gets to the point, precise words, no exclamation marks.' where name = 'Ana';
update public.personas set voice = 'Relaxed and warm. Short sentences, plain words. Asks one question at a time.' where name = 'Kai';
update public.personas set voice = 'Talks about the salon''s clients and front desk, not code. Practical and upbeat.' where name = 'Noor';
