-- Final hardening review fixes.
-- 1. Index on rate_limit_counters(window_start) so the cleanup in consume_rate_limit_window no longer scans
--    the table, and bound the cleanup to 100 rows per call.
-- 2. Explicit service_role grant on admin_release_failed_invoice (no reliance on default privileges).

create index if not exists rate_limit_counters_window_idx on public.rate_limit_counters (window_start);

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
  -- Bounded cleanup: at most 100 expired rows per call, found through rate_limit_counters_window_idx.
  delete from public.rate_limit_counters c
  where (c.key, c.window_start) in (
    select o.key, o.window_start from public.rate_limit_counters o
    where o.window_start < p_now - interval '1 day' limit 100
  );
  allowed := current_hits <= p_max;
  hits := current_hits;
  retry_after_seconds := greatest(1, ceil(extract(epoch from (win + make_interval(secs => p_window_seconds) - p_now)))::integer);
  return next;
end;
$$;

revoke all on function public.consume_rate_limit_window(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_window(text, integer, integer, timestamptz) to service_role;

revoke all on function public.admin_release_failed_invoice(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_release_failed_invoice(uuid, text, text, text, text, jsonb) to service_role;
