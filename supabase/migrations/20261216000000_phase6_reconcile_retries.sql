-- Phase 6 (FEAT-003): persisted settlement reconciliation.
--
-- Immediate verification right after Jupiter /execute is the primary path. A scheduled sweep and
-- opportunistic processing on backend activity are the backup. All retry state lives here, so a
-- restart or a new serverless instance loses nothing and no in-process timer exists.
--
-- * payments.reconcile_attempts / last_attempt_at / next_retry_at / last_error / reconcile_state
--   describe the retry schedule. The capped exponential backoff itself is computed in TypeScript
--   (src/lib/payments/reconcile.ts) and passed in as a number of seconds, so SQL stays rule free.
-- * claim_payment_reconcile is the atomic claim. It takes the row lock, checks that the payment is
--   in flight, still pending and due, and that no live lease exists, then takes a short lease. Two
--   concurrent callers or two scheduler runs cannot both claim the same payment. A crashed worker's
--   lease simply expires. settle_payment remains idempotent on top of this.
-- * payment_reconcile_attempts is an append only log of every attempt (service role only).

alter table public.payments
  add column reconcile_attempts integer not null default 0 check (reconcile_attempts >= 0),
  add column last_attempt_at timestamptz,
  add column next_retry_at timestamptz,
  add column last_error text,
  add column reconcile_lease_until timestamptz,
  add column reconcile_state text not null default 'pending'
    check (reconcile_state in ('pending', 'resolved', 'review'));

-- Payments that already reached a terminal state before this migration are resolved.
update public.payments set reconcile_state = 'resolved' where payment_status in ('confirmed', 'failed', 'expired');

create index payments_reconcile_due_idx on public.payments (next_retry_at)
  where reconcile_state = 'pending' and payment_status in ('submitted', 'confirming');

create table public.payment_reconcile_attempts (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments (id) on delete cascade,
  attempt_no integer not null check (attempt_no >= 1),
  trigger_source text not null check (trigger_source in ('immediate', 'scheduled', 'opportunistic', 'manual')),
  outcome text not null,
  retryable boolean not null,
  next_retry_at timestamptz,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (payment_id, attempt_no)
);

create index payment_reconcile_attempts_payment_idx on public.payment_reconcile_attempts (payment_id);

create trigger payment_reconcile_attempts_append_only before update or delete on public.payment_reconcile_attempts
  for each row execute function public.reject_mutation();

-- Service role only. No policy and no grant for anon or authenticated.
alter table public.payment_reconcile_attempts enable row level security;
revoke all on public.payment_reconcile_attempts from anon, authenticated;

-- A payment that was in review before this migration, or that a person moved back, is not retried
-- automatically. Only submitted and confirming payments are claimable.

create or replace function public.claim_payment_reconcile(p_reference text, p_lease_seconds integer default 60)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  if cur.payment_status not in ('submitted', 'confirming') or cur.reconcile_state <> 'pending' then
    return jsonb_build_object('claimed', false, 'reason', 'not_eligible', 'payment', public.payment_json(cur));
  end if;
  if cur.reconcile_lease_until is not null and cur.reconcile_lease_until > now() then
    return jsonb_build_object('claimed', false, 'reason', 'leased', 'payment', public.payment_json(cur));
  end if;
  if cur.next_retry_at is not null and cur.next_retry_at > now() then
    return jsonb_build_object('claimed', false, 'reason', 'not_due', 'payment', public.payment_json(cur));
  end if;
  update public.payments
     set reconcile_attempts = reconcile_attempts + 1,
         last_attempt_at = now(),
         reconcile_lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 1))
   where id = cur.id
   returning * into cur;
  return jsonb_build_object('claimed', true, 'attempt_no', cur.reconcile_attempts, 'payment', public.payment_json(cur));
end;
$$;

-- Ends an attempt. p_result: retry (schedule next_retry_at), resolved (terminal, stop) or review.
create or replace function public.finish_payment_reconcile(
  p_reference text,
  p_attempt_no integer,
  p_source text,
  p_result text,
  p_outcome text,
  p_delay_seconds integer default null,
  p_detail jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  next_at timestamptz;
begin
  if p_result not in ('retry', 'resolved', 'review') then
    raise exception 'invalid reconcile result %', p_result using errcode = '22023';
  end if;
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  next_at := case when p_result = 'retry' then now() + make_interval(secs => greatest(coalesce(p_delay_seconds, 0), 0)) else null end;
  insert into public.payment_reconcile_attempts (payment_id, attempt_no, trigger_source, outcome, retryable, next_retry_at, detail)
  values (cur.id, p_attempt_no, p_source, p_outcome, p_result = 'retry', next_at, p_detail)
  on conflict (payment_id, attempt_no) do nothing;
  update public.payments
     set reconcile_lease_until = null,
         next_retry_at = next_at,
         last_error = case when p_result = 'resolved' then null else p_outcome end,
         reconcile_state = case p_result when 'retry' then 'pending' when 'resolved' then 'resolved' else 'review' end
   where id = cur.id
   returning * into cur;
  return public.payment_json(cur);
end;
$$;

-- In flight payments that are due now, oldest first. Bounded by p_limit.
create or replace function public.list_due_payment_reconciliations(p_limit integer)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(r), '[]'::jsonb) from (
    select reference, payment_status
      from public.payments
     where payment_status in ('submitted', 'confirming')
       and reconcile_state = 'pending'
       and (next_retry_at is null or next_retry_at <= now())
       and (reconcile_lease_until is null or reconcile_lease_until <= now())
     order by coalesce(next_retry_at, created_at), created_at
     limit least(greatest(p_limit, 1), 100)
  ) r
$$;

-- Unsigned orders past their expiry (initiated or awaiting a signature).
create or replace function public.list_expired_unsigned_payments(p_limit integer)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(r), '[]'::jsonb) from (
    select reference, payment_status
      from public.payments
     where payment_status in ('initiated', 'awaiting_signature') and order_expires_at < now()
     order by order_expires_at
     limit least(greatest(p_limit, 1), 100)
  ) r
$$;

revoke all on function public.claim_payment_reconcile(text, integer) from public, anon, authenticated;
revoke all on function public.finish_payment_reconcile(text, integer, text, text, text, integer, jsonb) from public, anon, authenticated;
revoke all on function public.list_due_payment_reconciliations(integer) from public, anon, authenticated;
revoke all on function public.list_expired_unsigned_payments(integer) from public, anon, authenticated;
