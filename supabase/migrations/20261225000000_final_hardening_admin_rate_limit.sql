-- Final hardening FEAT-004: shared admin rate limiter.
-- State lives in public.rate_limit_counters (RLS enabled, no policies, service role only), so every
-- serverless instance sees the same counters. One atomic INSERT ... ON CONFLICT DO UPDATE per call.
-- Fixed windows: a burst across a window boundary can reach up to twice the limit. This is documented
-- in SECURITY.md. p_now exists so tests can move time without sleeping. Service role callers only.

create or replace function public.consume_rate_limit_window(
  p_key text,
  p_window_seconds integer,
  p_max integer,
  p_now timestamptz default now()
)
returns table (allowed boolean, hits integer, retry_after_seconds integer)
language plpgsql
security invoker
set search_path = public
as $$
declare
  win timestamptz;
  current_hits integer;
begin
  if p_window_seconds is null or p_window_seconds < 1 or p_max is null or p_max < 1 then
    raise exception 'invalid rate limit arguments';
  end if;
  win := to_timestamp(floor(extract(epoch from p_now) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters as r (key, window_start, hits)
  values (p_key, win, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits into current_hits;
  delete from public.rate_limit_counters where window_start < p_now - interval '1 day';
  allowed := current_hits <= p_max;
  hits := current_hits;
  retry_after_seconds := greatest(1, ceil(extract(epoch from (win + make_interval(secs => p_window_seconds) - p_now)))::integer);
  return next;
end;
$$;

revoke all on function public.consume_rate_limit_window(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_window(text, integer, integer, timestamptz) to service_role;
