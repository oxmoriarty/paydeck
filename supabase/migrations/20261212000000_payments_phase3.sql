-- Phase 3: payment lifecycle, idempotency, settlement and DB level guards.
-- Status vocabulary (snake case codes for the spec names in PAYMENT_FLOWS.md):
--   payments.payment_status: initiated, awaiting_signature, submitted, confirming, confirmed,
--                            failed, expired, requires_review
--   payments.verification_status: unverified, verified, mismatch
--   invoices.status: draft, open (Awaiting Payment), processing, paid, underpaid, expired, cancelled

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.payments
  add column order_transaction text,
  add column recent_blockhash text,
  add column last_valid_block_height numeric(38, 0),
  add column order_expires_at timestamptz,
  add column jupiter_router text,
  add column quote jsonb,
  add column execute_evidence jsonb;

comment on column public.payments.order_transaction is
  'Unsigned transaction returned by Jupiter /order. Not a secret. Cleared when the payment leaves awaiting_signature. Signed payloads are never stored.';
comment on column public.payments.execute_evidence is
  'Sanitized Jupiter /execute response. Evidence only, never proof of settlement.';

alter table public.payments
  add constraint payments_status_valid check (payment_status in
    ('initiated', 'awaiting_signature', 'submitted', 'confirming', 'confirmed', 'failed', 'expired', 'requires_review')),
  add constraint payments_verification_valid check (verification_status in ('unverified', 'verified', 'mismatch')),
  -- A payment can only be Confirmed with a finalized, backend verified on-chain result.
  add constraint payments_confirmed_requires_verification check (
    payment_status <> 'confirmed'
    or (
      verification_status = 'verified'
      and finalized_at is not null
      and transaction_signature is not null
      and output_usdc_value is not null
      and output_usdc_value > 0
    )
  );

alter table public.invoices
  add constraint invoices_status_valid check (status in
    ('draft', 'open', 'processing', 'paid', 'underpaid', 'expired', 'cancelled'));

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.payment_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
as $$
  select case p_from
    when 'initiated' then p_to in ('awaiting_signature', 'failed', 'expired')
    when 'awaiting_signature' then p_to in ('submitted', 'failed', 'expired')
    when 'submitted' then p_to in ('confirming', 'confirmed', 'failed', 'requires_review')
    when 'confirming' then p_to in ('confirmed', 'failed', 'requires_review')
    when 'requires_review' then p_to in ('confirming', 'confirmed', 'failed')
    else false
  end
$$;

create or replace function public.guard_payment_update()
returns trigger
language plpgsql
as $$
begin
  if new.reference is distinct from old.reference
     or new.payer_wallet_address is distinct from old.payer_wallet_address
     or new.recipient_wallet_address is distinct from old.recipient_wallet_address
     or new.input_mint is distinct from old.input_mint
     or new.output_mint is distinct from old.output_mint
     or new.output_token_program is distinct from old.output_token_program
     or new.invoice_id is distinct from old.invoice_id
     or new.payment_request_id is distinct from old.payment_request_id then
    raise exception 'payment order fields are immutable' using errcode = '23514';
  end if;
  if old.transaction_signature is not null and new.transaction_signature is distinct from old.transaction_signature then
    raise exception 'payment signature is immutable' using errcode = '23514';
  end if;
  if old.verification_status = 'verified' and new.verification_status <> 'verified' then
    raise exception 'verification result cannot be reverted' using errcode = '23514';
  end if;
  if new.payment_status <> old.payment_status
     and not public.payment_transition_allowed(old.payment_status, new.payment_status) then
    raise exception 'invalid payment transition % -> %', old.payment_status, new.payment_status
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger payments_guard before update on public.payments
  for each row execute function public.guard_payment_update();

-- Paid and Underpaid are only reachable through a confirmed payment that consumed the invoice.
create or replace function public.guard_invoice_settlement()
returns trigger
language plpgsql
as $$
begin
  if old.status in ('paid', 'underpaid') and new.status is distinct from old.status then
    raise exception 'settled invoices are final' using errcode = '23514';
  end if;
  if new.status in ('paid', 'underpaid') and (
    new.consumed_by_payment_id is null
    or not exists (
      select 1 from public.payments p
       where p.id = new.consumed_by_payment_id
         and p.invoice_id = new.id
         and p.payment_status = 'confirmed'
         and p.verification_status = 'verified'
    )
  ) then
    raise exception 'invoice settlement requires a verified payment' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger invoices_settlement_guard before update on public.invoices
  for each row execute function public.guard_invoice_settlement();

-- ---------------------------------------------------------------------------
-- Server-only functions
-- ---------------------------------------------------------------------------

-- Numeric columns are returned as text so JavaScript never rounds base unit amounts.
create or replace function public.payment_json(p public.payments)
returns jsonb
language sql
stable
as $$
  select to_jsonb(p) || jsonb_build_object(
    'input_amount_base_units', p.input_amount_base_units::text,
    'output_amount_base_units', p.output_amount_base_units::text,
    'output_usdc_value', p.output_usdc_value::text,
    'last_valid_block_height', p.last_valid_block_height::text
  )
$$;

create or replace function public.claim_idempotency(p_scope text, p_key text, p_hash text)
returns jsonb
language plpgsql
as $$
declare
  existing public.idempotency_records;
  new_id uuid;
begin
  insert into public.idempotency_records (scope, idempotency_key, request_hash)
  values (p_scope, p_key, p_hash)
  on conflict (scope, idempotency_key) do nothing
  returning id into new_id;
  if new_id is not null then
    return jsonb_build_object('created', true, 'request_hash', p_hash, 'response_reference', null);
  end if;
  select * into existing from public.idempotency_records
   where scope = p_scope and idempotency_key = p_key;
  return jsonb_build_object('created', false, 'request_hash', existing.request_hash,
                            'response_reference', existing.response_reference);
end;
$$;

create or replace function public.complete_idempotency(p_scope text, p_key text, p_reference text)
returns void
language sql
as $$
  update public.idempotency_records
     set response_reference = p_reference
   where scope = p_scope and idempotency_key = p_key and response_reference is null
$$;

-- Creates the payment in awaiting_signature with its audit events. All values are server derived.
create or replace function public.create_payment(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.payments;
begin
  insert into public.payments (
    reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address,
    invoice_id, payment_request_id, input_mint, input_token_program, input_amount_base_units,
    output_mint, output_token_program, jupiter_request_id, jupiter_router, recent_blockhash,
    last_valid_block_height, order_expires_at, order_transaction, quote, payment_status, verification_status
  ) values (
    p->>'reference', nullif(p->>'payer_user_id', '')::uuid, p->>'payer_wallet_address',
    nullif(p->>'recipient_user_id', '')::uuid, p->>'recipient_wallet_address',
    nullif(p->>'invoice_id', '')::uuid, nullif(p->>'payment_request_id', '')::uuid,
    p->>'input_mint', p->>'input_token_program', (p->>'input_amount_base_units')::numeric,
    p->>'output_mint', p->>'output_token_program', p->>'jupiter_request_id', p->>'jupiter_router',
    p->>'recent_blockhash', nullif(p->>'last_valid_block_height', '')::numeric,
    (p->>'order_expires_at')::timestamptz, p->>'order_transaction', p->'quote',
    'initiated', 'unverified'
  ) returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'order_created', null, 'initiated', '{}'::jsonb);
  update public.payments set payment_status = 'awaiting_signature' where id = created.id returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'awaiting_signature', 'initiated', 'awaiting_signature', '{}'::jsonb);
  return public.payment_json(created);
end;
$$;

create or replace function public.get_payment(p_reference text)
returns jsonb
language sql
stable
as $$
  select public.payment_json(p) from public.payments p where p.reference = p_reference
$$;

-- Atomic compare and set. Returns {applied:false} when the payment is not in an expected state.
create or replace function public.transition_payment(
  p_reference text,
  p_from text[],
  p_to text,
  p_event text,
  p_meta jsonb default '{}'::jsonb,
  p_failure_code text default null,
  p_failure_safe text default null,
  p_verification text default null,
  p_evidence jsonb default null
)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  prev text;
begin
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  prev := cur.payment_status;
  if not (cur.payment_status = any (p_from)) then
    return jsonb_build_object('applied', false, 'payment', public.payment_json(cur));
  end if;
  update public.payments
     set payment_status = p_to,
         failure_code = coalesce(p_failure_code, failure_code),
         failure_detail_safe = coalesce(p_failure_safe, failure_detail_safe),
         verification_status = coalesce(p_verification, verification_status),
         execute_evidence = coalesce(p_evidence, execute_evidence),
         order_transaction = case when p_to = 'awaiting_signature' then order_transaction else null end
   where id = cur.id
   returning * into cur;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, p_event, prev, p_to, p_meta);
  return jsonb_build_object('applied', true, 'payment', public.payment_json(cur));
end;
$$;

-- awaiting_signature -> submitted, binding the signature to exactly one payment (unique index).
create or replace function public.record_submission(p_reference text, p_signature text, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.payment_status <> 'awaiting_signature' then
    return jsonb_build_object('applied', false, 'payment', public.payment_json(cur));
  end if;
  update public.payments
     set payment_status = 'submitted',
         transaction_signature = p_signature,
         submitted_at = now(),
         order_transaction = null
   where id = cur.id
   returning * into cur;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'submitted', 'awaiting_signature', 'submitted', p_meta);
  return jsonb_build_object('applied', true, 'payment', public.payment_json(cur));
end;
$$;

-- Final settlement from a finalized, backend verified on-chain result.
-- outcome: settled | already_settled | invoice_conflict | not_settleable
create or replace function public.settle_payment(p_reference text, p_actual_usdc numeric, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
  new_invoice_status text;
  from_status text;
begin
  if p_actual_usdc is null or p_actual_usdc <= 0 then
    raise exception 'settlement requires a positive verified amount' using errcode = '23514';
  end if;
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.payment_status = 'confirmed' then
    return jsonb_build_object('outcome', 'already_settled', 'payment', public.payment_json(cur), 'invoice_status', null);
  end if;
  if cur.payment_status not in ('submitted', 'confirming', 'requires_review') or cur.transaction_signature is null then
    return jsonb_build_object('outcome', 'not_settleable', 'payment', public.payment_json(cur), 'invoice_status', null);
  end if;
  from_status := cur.payment_status;

  if cur.invoice_id is not null then
    select * into inv from public.invoices where id = cur.invoice_id for update;
    if inv.consumed_by_payment_id is not null and inv.consumed_by_payment_id <> cur.id
       or inv.status = 'cancelled' then
      -- Real, verified transfer that cannot be associated with the invoice. Never silently attach it.
      update public.payments
         set verification_status = 'verified',
             output_amount_base_units = p_actual_usdc,
             output_usdc_value = p_actual_usdc,
             finalized_at = coalesce(finalized_at, now()),
             payment_status = 'requires_review',
             failure_code = 'invoice_unavailable',
             failure_detail_safe = 'The payment was received but the invoice could not accept it. Review is required.'
       where id = cur.id
       returning * into cur;
      insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
      values (cur.id, 'invoice_conflict', from_status, 'requires_review',
              p_meta || jsonb_build_object('actual_usdc', p_actual_usdc::text));
      return jsonb_build_object('outcome', 'invoice_conflict', 'payment', public.payment_json(cur), 'invoice_status', inv.status);
    end if;
  end if;

  update public.payments
     set verification_status = 'verified',
         output_amount_base_units = p_actual_usdc,
         output_usdc_value = p_actual_usdc,
         finalized_at = coalesce(finalized_at, now()),
         confirmed_at = coalesce(confirmed_at, now()),
         payment_status = 'confirmed',
         failure_code = null,
         failure_detail_safe = null
   where id = cur.id
   returning * into cur;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'settled', from_status, 'confirmed', p_meta || jsonb_build_object('actual_usdc', p_actual_usdc::text));

  if cur.invoice_id is not null then
    new_invoice_status := case when p_actual_usdc >= inv.minimum_settlement_usdc_base_units then 'paid' else 'underpaid' end;
    update public.invoices
       set consumed_by_payment_id = cur.id, status = new_invoice_status
     where id = inv.id;
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'invoice_' || new_invoice_status, 'confirmed', 'confirmed',
            jsonb_build_object(
              'target_usdc', inv.settlement_target_usdc_base_units::text,
              'minimum_usdc', inv.minimum_settlement_usdc_base_units::text,
              'actual_usdc', p_actual_usdc::text,
              'excess_usdc', greatest(p_actual_usdc - inv.settlement_target_usdc_base_units, 0)::text));
  end if;
  return jsonb_build_object('outcome', 'settled', 'payment', public.payment_json(cur), 'invoice_status', new_invoice_status);
end;
$$;

-- References that need reconciliation: in flight payments that have been idle, and unsigned
-- orders past their expiry.
create or replace function public.list_reconcilable_payments(p_idle_seconds integer, p_limit integer)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(r), '[]'::jsonb) from (
    select reference, payment_status
      from public.payments
     where (payment_status in ('submitted', 'confirming', 'requires_review')
            and updated_at < now() - make_interval(secs => p_idle_seconds))
        or (payment_status in ('initiated', 'awaiting_signature') and order_expires_at < now())
     order by updated_at
     limit p_limit
  ) r
$$;

revoke all on function public.payment_json(public.payments) from public, anon, authenticated;
revoke all on function public.claim_idempotency(text, text, text) from public, anon, authenticated;
revoke all on function public.complete_idempotency(text, text, text) from public, anon, authenticated;
revoke all on function public.create_payment(jsonb) from public, anon, authenticated;
revoke all on function public.get_payment(text) from public, anon, authenticated;
revoke all on function public.transition_payment(text, text[], text, text, jsonb, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.record_submission(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.settle_payment(text, numeric, jsonb) from public, anon, authenticated;
revoke all on function public.list_reconcilable_payments(integer, integer) from public, anon, authenticated;

-- Frees a claim that never produced a payment so the client can retry with the same key.
create or replace function public.release_idempotency(p_scope text, p_key text)
returns void
language sql
as $$
  delete from public.idempotency_records
   where scope = p_scope and idempotency_key = p_key and response_reference is null
$$;

-- Late signature binding. When the fee payer is not the taker (RFQ or gasless routes) the transaction
-- signature only exists after Jupiter co-signs, so it is attached from /execute or recovered on chain.
create or replace function public.attach_signature(p_reference text, p_signature text, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.transaction_signature is not null
     or cur.payment_status not in ('submitted', 'confirming', 'requires_review') then
    return jsonb_build_object('applied', false, 'payment', public.payment_json(cur));
  end if;
  update public.payments set transaction_signature = p_signature where id = cur.id returning * into cur;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'signature_attached', cur.payment_status, cur.payment_status, p_meta);
  return jsonb_build_object('applied', true, 'payment', public.payment_json(cur));
end;
$$;

revoke all on function public.release_idempotency(text, text) from public, anon, authenticated;
revoke all on function public.attach_signature(text, text, jsonb) from public, anon, authenticated;
