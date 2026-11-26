-- RL-09: how often Ana's review answer is cut by max_tokens (4000 in lib/ai/config.ts). Not a migration: run by hand in the SQL editor.
-- Columns are those of public.ai_calls (supabase/migrations/20261127120000_rl12_ai_calls.sql). Finished real calls only: the stub's usage is fictional.
-- If max_tokens_pct is above a few percent, or p95_output_tokens is near the cap, raise MAX_OUTPUT_TOKENS.review (reasoning counts as output).
select
  count(*) as calls,
  count(*) filter (where error_code = 'max_tokens') as max_tokens_calls,
  round(100.0 * count(*) filter (where error_code = 'max_tokens') / nullif(count(*), 0), 2) as max_tokens_pct,
  percentile_cont(0.5) within group (order by output_tokens) as p50_output_tokens,
  percentile_cont(0.95) within group (order by output_tokens) as p95_output_tokens
from public.ai_calls
where purpose = 'review'
  and provider <> 'stub'
  and status in ('ok', 'error')
  and created_at >= now() - interval '7 days';
