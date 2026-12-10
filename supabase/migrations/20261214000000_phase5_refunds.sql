-- Phase 5: merchant initiated refunds, refund verification state, and the invoice insert grant revocation.
-- A refund is a NEW outgoing USDC transfer signed by the merchant wallet. Nothing here reverses a payment.
-- All functions are server only (service role). Clients never create or change refunds directly.
--
-- Refund lifecycle (codes): pending (transaction built, not signed or not reported) -> submitted
--   (signature recorded) -> confirmed (finalized and matched on chain) | failed | requires_review.
--   pending -> failed when the order window passes without a signature.
--   submitted -> failed only after the blockhash expired and the signature never landed.
--   requires_review -> confirmed | failed after independent re-verification.

-- ---------------------------------------------------------------------------
-- Revoke direct client writes (Phase 4 risk): invoices and refunds are created by the server only
-- ---------------------------------------------------------------------------

drop policy if exists invoices_insert_own on public.invoices;
revoke insert on public.invoices from authenticated;

drop policy if exists refunds_insert_merchant on public.refunds;
revoke insert on public.refunds from authenticated;

-- ---------------------------------------------------------------------------
-- Refund columns and constraints
-- ---------------------------------------------------------------------------

alter table public.refunds
  add column reference text unique,
  add column recent_blockhash text,
  add column last_valid_block_height numeric(38, 0),
  add column order_expires_at timestamptz,
  add column verified_amount_usdc_base_units numeric(38, 0),
  add column failure_code text,
  add column submitted_at timestamptz,
  add column confirmed_at timestamptz,
  add constraint refunds_status_valid check (status in ('pending', 'submitted', 'confirmed', 'failed', 'requires_review')),
  add constraint refunds_confirmed_verified check (
    status <> 'confirmed'
    or (transaction_signature is not null and coalesce(verified_amount_usdc_base_units = amount_usdc_base_units, false))
  );

create index refunds_original_payment_idx on public.refunds (original_payment_id);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create or replace function public.refund_json(r public.refunds)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'reference', r.reference,
    'status', r.status,
    'recipient_wallet_address', r.recipient_wallet_address,
    'amount_usdc_base_units', r.amount_usdc_base_units::text,
    'verified_amount_usdc_base_units', r.verified_amount_usdc_base_units::text,
    'transaction_signature', r.transaction_signature,
    'recent_blockhash', r.recent_blockhash,
    'order_expires_at', r.order_expires_at,
    'failure_code', r.failure_code,
    'created_at', r.created_at,
    'submitted_at', r.submitted_at,
    'confirmed_at', r.confirmed_at,
    'original_payment_id', r.original_payment_id,
    'merchant_user_id', r.merchant_user_id
  )
$$;

-- Amount that is still available to refund: the verified received output less every refund that is
-- confirmed, in flight, or still inside its signing window.
create or replace function public.refund_reserved(p_payment_id uuid)
returns numeric
language sql
stable
as $$
  select coalesce(sum(r.amount_usdc_base_units), 0)
    from public.refunds r
   where r.original_payment_id = p_payment_id
     and (r.status in ('submitted', 'confirmed', 'requires_review')
          or (r.status = 'pending' and r.order_expires_at > now()))
$$;

-- Creates a pending refund. The destination is the verified payer wallet stored on the original
-- payment. The payment row lock serializes concurrent refunds for the same payment.
create or replace function public.create_refund(
  p_original_reference text,
  p_merchant uuid,
  p_amount numeric,
  p_reference text,
  p_blockhash text,
  p_last_valid numeric,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
as $$
declare
  pay public.payments;
  created public.refunds;
  refundable numeric;
begin
  select * into pay from public.payments where reference = p_original_reference for update;
  if not found or pay.recipient_user_id is distinct from p_merchant then
    return jsonb_build_object('rejected', 'not_found');
  end if;
  if pay.payment_status <> 'confirmed' or pay.verification_status <> 'verified'
     or pay.output_usdc_value is null or pay.output_usdc_value <= 0 then
    return jsonb_build_object('rejected', 'not_refundable');
  end if;
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('rejected', 'invalid_amount');
  end if;

  -- Release unsigned refunds whose signing window has passed.
  update public.refunds
     set status = 'failed', failure_code = 'order_expired'
   where original_payment_id = pay.id and status = 'pending' and order_expires_at <= now();

  refundable := pay.output_usdc_value - public.refund_reserved(pay.id);
  if p_amount > refundable then
    return jsonb_build_object('rejected', 'exceeds_refundable', 'refundable', greatest(refundable, 0)::text);
  end if;

  insert into public.refunds (
    reference, original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units,
    status, recent_blockhash, last_valid_block_height, order_expires_at
  ) values (
    p_reference, pay.id, p_merchant, pay.payer_wallet_address, p_amount,
    'pending', p_blockhash, p_last_valid, p_expires_at
  ) returning * into created;

  return jsonb_build_object(
    'refund', public.refund_json(created),
    'signer_wallet_address', pay.recipient_wallet_address,
    'refundable_after', (refundable - p_amount)::text
  );
end;
$$;

create or replace function public.get_refund(p_reference text)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'refund', public.refund_json(r),
           'signer_wallet_address', p.recipient_wallet_address,
           'payment_reference', p.reference
         )
    from public.refunds r
    join public.payments p on p.id = r.original_payment_id
   where r.reference = p_reference
$$;

-- Refunds and the remaining refundable amount for one payment. Authorization is done by the caller.
create or replace function public.payment_refunds(p_payment_reference text)
returns jsonb
language plpgsql
stable
as $$
declare
  pay public.payments;
  items jsonb;
begin
  select * into pay from public.payments where reference = p_payment_reference;
  if not found then
    return null;
  end if;
  select coalesce(jsonb_agg(public.refund_json(r) order by r.created_at desc), '[]'::jsonb) into items
    from public.refunds r where r.original_payment_id = pay.id;
  return jsonb_build_object(
    'received_usdc_base_units', pay.output_usdc_value::text,
    'refunded_usdc_base_units', (
      select coalesce(sum(r.amount_usdc_base_units), 0)::text from public.refunds r
       where r.original_payment_id = pay.id and r.status = 'confirmed'),
    'refundable_usdc_base_units', case
      when pay.payment_status = 'confirmed' and pay.verification_status = 'verified' and pay.output_usdc_value is not null
        then greatest(pay.output_usdc_value - public.refund_reserved(pay.id), 0)::text else '0' end,
    'refunds', items
  );
end;
$$;

-- Records the signature the merchant wallet reported. Only a pending refund inside its signing
-- window accepts one. A transaction cannot land after its blockhash expires, which is well inside
-- the window, so an expired pending refund can never turn into a hidden transfer.
create or replace function public.record_refund_submission(p_reference text, p_merchant uuid, p_signature text)
returns jsonb
language plpgsql
as $$
declare
  cur public.refunds;
begin
  select * into cur from public.refunds where reference = p_reference for update;
  if not found or cur.merchant_user_id <> p_merchant then
    return null;
  end if;
  if cur.status <> 'pending' then
    return jsonb_build_object('applied', false, 'refund', public.refund_json(cur));
  end if;
  if cur.order_expires_at <= now() then
    update public.refunds set status = 'failed', failure_code = 'order_expired' where id = cur.id returning * into cur;
    return jsonb_build_object('applied', false, 'refund', public.refund_json(cur));
  end if;
  update public.refunds
     set status = 'submitted', transaction_signature = p_signature, submitted_at = now()
   where id = cur.id returning * into cur;
  return jsonb_build_object('applied', true, 'refund', public.refund_json(cur));
end;
$$;

-- Compare and set transition for refunds. Confirmation goes through settle_refund only.
create or replace function public.transition_refund(p_reference text, p_from text[], p_to text, p_failure_code text default null)
returns jsonb
language plpgsql
as $$
declare
  cur public.refunds;
begin
  if p_to = 'confirmed' or p_to not in ('failed', 'requires_review', 'submitted') then
    raise exception 'invalid refund transition target' using errcode = '22023';
  end if;
  update public.refunds
     set status = p_to, failure_code = p_failure_code
   where reference = p_reference and status = any(p_from)
  returning * into cur;
  if not found then
    return null;
  end if;
  return jsonb_build_object('applied', true, 'refund', public.refund_json(cur));
end;
$$;

-- Marks a refund confirmed. The caller passes the amount read from finalized chain data. Anything
-- other than the exact refund amount is refused, and the total of confirmed refunds can never
-- exceed the verified received amount.
create or replace function public.settle_refund(p_reference text, p_verified numeric)
returns jsonb
language plpgsql
as $$
declare
  cur public.refunds;
  pay public.payments;
begin
  select * into cur from public.refunds where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.status = 'confirmed' then
    return jsonb_build_object('outcome', 'already_settled', 'refund', public.refund_json(cur));
  end if;
  if cur.status not in ('submitted', 'requires_review') or cur.transaction_signature is null then
    return jsonb_build_object('outcome', 'not_settleable', 'refund', public.refund_json(cur));
  end if;
  select * into pay from public.payments where id = cur.original_payment_id for update;
  if p_verified is distinct from cur.amount_usdc_base_units
     or (select coalesce(sum(r.amount_usdc_base_units), 0) from public.refunds r
          where r.original_payment_id = pay.id and r.status = 'confirmed') + cur.amount_usdc_base_units > pay.output_usdc_value then
    update public.refunds set status = 'requires_review', failure_code = 'verification_amount_mismatch'
     where id = cur.id returning * into cur;
    return jsonb_build_object('outcome', 'mismatch', 'refund', public.refund_json(cur));
  end if;
  update public.refunds
     set status = 'confirmed', verified_amount_usdc_base_units = p_verified, confirmed_at = now(), failure_code = null
   where id = cur.id returning * into cur;
  return jsonb_build_object('outcome', 'settled', 'refund', public.refund_json(cur));
end;
$$;

create or replace function public.list_reconcilable_refunds(p_idle_seconds integer, p_limit integer)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(r), '[]'::jsonb) from (
    select reference, status
      from public.refunds
     where (status in ('submitted', 'requires_review') and updated_at < now() - make_interval(secs => p_idle_seconds))
        or (status = 'pending' and order_expires_at < now())
     order by updated_at
     limit p_limit
  ) r
$$;

revoke all on function public.refund_json(public.refunds) from public, anon, authenticated;
revoke all on function public.refund_reserved(uuid) from public, anon, authenticated;
revoke all on function public.create_refund(text, uuid, numeric, text, text, numeric, timestamptz) from public, anon, authenticated;
revoke all on function public.get_refund(text) from public, anon, authenticated;
revoke all on function public.payment_refunds(text) from public, anon, authenticated;
revoke all on function public.record_refund_submission(text, uuid, text) from public, anon, authenticated;
revoke all on function public.transition_refund(text, text[], text, text) from public, anon, authenticated;
revoke all on function public.settle_refund(text, numeric) from public, anon, authenticated;
revoke all on function public.list_reconcilable_refunds(integer, integer) from public, anon, authenticated;
