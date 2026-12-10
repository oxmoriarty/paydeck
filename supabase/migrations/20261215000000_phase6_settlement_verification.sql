-- Phase 6 (FEAT-002): shared settlement verification for invoices and payment requests.
--
-- * The minimum settlement check now covers payment requests. The minimum is fixed server side at
--   order creation (payments.required_*), never taken from the client, and is compared with the
--   USDC amount derived from finalized on-chain balances by the backend.
-- * Invoice tolerance (INVOICE_SETTLEMENT_TOLERANCE_BPS, approved default 50) is stored on the
--   invoice for traceability. Payment requests use zero tolerance.
-- * Every settlement stores expected, actual, tolerance and minimum in payments.settlement_evidence.
-- * Underpaid (invoice) is terminal: no top-up, no automatic refund. A request that settles below
--   its minimum becomes Underpaid with the same rule.

alter table public.payments
  add column required_target_usdc_base_units numeric(38, 0) check (required_target_usdc_base_units is null or required_target_usdc_base_units > 0),
  add column required_minimum_usdc_base_units numeric(38, 0) check (required_minimum_usdc_base_units is null or required_minimum_usdc_base_units > 0),
  add column settlement_evidence jsonb,
  add constraint payments_required_minimum_le_target
    check (required_minimum_usdc_base_units is null or required_target_usdc_base_units is null
           or required_minimum_usdc_base_units <= required_target_usdc_base_units);

alter table public.invoices
  add column settlement_tolerance_bps integer check (settlement_tolerance_bps is null or settlement_tolerance_bps between 0 and 10000);

alter table public.payment_requests drop constraint payment_requests_status_valid;
alter table public.payment_requests
  add constraint payment_requests_status_valid check (status in ('pending', 'paid', 'underpaid', 'expired', 'cancelled'));

-- Signature uniqueness already exists (payments.transaction_signature unique). Make the intent explicit
-- for the invoice and request association too: one confirmed payment per request.
create unique index payments_one_confirmed_per_request
  on public.payments (payment_request_id) where payment_request_id is not null and payment_status = 'confirmed';

create or replace function public.create_invoice(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.invoices;
begin
  insert into public.invoices (
    reference, merchant_user_id, description, amount_minor, currency_code,
    settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, settlement_tolerance_bps, status, expires_at
  ) values (
    p->>'reference', (p->>'merchant_user_id')::uuid, p->>'description', (p->>'amount_minor')::bigint,
    p->>'currency_code', (p->>'settlement_target_usdc_base_units')::numeric,
    (p->>'minimum_settlement_usdc_base_units')::numeric,
    nullif(p->>'settlement_tolerance_bps', '')::integer, 'open', (p->>'expires_at')::timestamptz
  ) returning * into created;
  return public.invoice_json(created);
end;
$$;

create or replace function public.create_payment(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.payments;
  inv public.invoices;
  req public.payment_requests;
  v_invoice_id uuid := nullif(p->>'invoice_id', '')::uuid;
  v_request_id uuid := nullif(p->>'payment_request_id', '')::uuid;
  v_recipient uuid := nullif(p->>'recipient_user_id', '')::uuid;
begin
  if v_invoice_id is not null and v_request_id is not null then
    return jsonb_build_object('rejected', 'invalid_target');
  end if;
  if v_invoice_id is not null then
    select * into inv from public.invoices where id = v_invoice_id for update;
    if not found or inv.merchant_user_id is distinct from v_recipient then
      return jsonb_build_object('rejected', 'invoice_unavailable');
    end if;
    if inv.status <> 'open' or inv.expires_at <= now() then
      return jsonb_build_object('rejected', 'invoice_unavailable');
    end if;
  elsif v_request_id is not null then
    select * into req from public.payment_requests where id = v_request_id for update;
    if not found or req.requester_user_id is distinct from v_recipient
       or req.status <> 'pending' or req.expires_at <= now() then
      return jsonb_build_object('rejected', 'request_unavailable');
    end if;
    if exists (
      select 1 from public.payments x
       where x.payment_request_id = req.id
         and x.payment_status in ('submitted', 'confirming', 'requires_review', 'confirmed')
    ) then
      return jsonb_build_object('rejected', 'request_unavailable');
    end if;
  end if;

  insert into public.payments (
    reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address,
    invoice_id, payment_request_id, input_mint, input_token_program, input_amount_base_units,
    output_mint, output_token_program, jupiter_request_id, jupiter_router, recent_blockhash,
    last_valid_block_height, order_expires_at, order_transaction, quote, payment_status, verification_status,
    required_target_usdc_base_units, required_minimum_usdc_base_units
  ) values (
    p->>'reference', nullif(p->>'payer_user_id', '')::uuid, p->>'payer_wallet_address',
    v_recipient, p->>'recipient_wallet_address',
    v_invoice_id, v_request_id,
    p->>'input_mint', p->>'input_token_program', (p->>'input_amount_base_units')::numeric,
    p->>'output_mint', p->>'output_token_program', p->>'jupiter_request_id', p->>'jupiter_router',
    p->>'recent_blockhash', nullif(p->>'last_valid_block_height', '')::numeric,
    (p->>'order_expires_at')::timestamptz, p->>'order_transaction', p->'quote',
    'initiated', 'unverified',
    nullif(p->>'required_target_usdc_base_units', '')::numeric, nullif(p->>'required_minimum_usdc_base_units', '')::numeric
  ) returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'order_created', null, 'initiated', '{}'::jsonb);
  update public.payments set payment_status = 'awaiting_signature' where id = created.id returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'awaiting_signature', 'initiated', 'awaiting_signature', '{}'::jsonb);
  return public.payment_json(created);
end;
$$;

create or replace function public.sync_after_payment_update()
returns trigger
language plpgsql
as $$
begin
  if new.payment_status is not distinct from old.payment_status then
    return new;
  end if;

  if new.invoice_id is not null then
    if new.payment_status = 'submitted' then
      update public.invoices set status = 'processing' where id = new.invoice_id and status = 'open';
    elsif new.payment_status in ('failed', 'expired') then
      -- Release the invoice only if nothing else is in flight for it.
      update public.invoices i
         set status = case when i.expires_at <= now() then 'expired' else 'open' end
       where i.id = new.invoice_id
         and i.status = 'processing'
         and not exists (
           select 1 from public.payments p
            where p.invoice_id = i.id and p.id <> new.id
              and p.payment_status in ('submitted', 'confirming', 'requires_review')
         );
    end if;
  end if;

  if new.payment_request_id is not null and new.payment_status = 'confirmed' then
    -- Paid only when the verified on-chain USDC met the minimum fixed at order time. Otherwise Underpaid (terminal).
    update public.payment_requests
       set status = case
             when new.required_minimum_usdc_base_units is not null
              and new.output_usdc_value >= new.required_minimum_usdc_base_units then 'paid'
             else 'underpaid' end
     where id = new.payment_request_id and status = 'pending';
  end if;
  return new;
end;
$$;

-- Final settlement from a finalized, backend verified on-chain result. p_actual_usdc is the USDC the
-- recipient token account gained, computed by the backend from finalized balances. Nothing the
-- client or Jupiter reported reaches this function as an amount.
-- outcome: settled | already_settled | invoice_conflict | minimum_unknown | not_settleable
create or replace function public.settle_payment(p_reference text, p_actual_usdc numeric, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
  req public.payment_requests;
  new_invoice_status text;
  from_status text;
  v_kind text := 'none';
  v_expected numeric;
  v_min numeric;
  v_tol integer;
  v_result text := null;
  v_evidence jsonb;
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
    v_kind := 'invoice';
    v_expected := inv.settlement_target_usdc_base_units;
    v_min := inv.minimum_settlement_usdc_base_units;
    v_tol := inv.settlement_tolerance_bps;
  elsif cur.payment_request_id is not null then
    select * into req from public.payment_requests where id = cur.payment_request_id for update;
    if cur.required_minimum_usdc_base_units is null or cur.required_target_usdc_base_units is null then
      -- The minimum is fixed at order time. Without it the amount cannot be judged, so never mark it Paid.
      update public.payments
         set verification_status = 'verified',
             output_amount_base_units = p_actual_usdc,
             output_usdc_value = p_actual_usdc,
             finalized_at = coalesce(finalized_at, now()),
             payment_status = 'requires_review',
             failure_code = 'verification_minimum_unknown'
       where id = cur.id
       returning * into cur;
      insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
      values (cur.id, 'minimum_unknown', from_status, 'requires_review',
              p_meta || jsonb_build_object('actual_usdc', p_actual_usdc::text));
      return jsonb_build_object('outcome', 'minimum_unknown', 'payment', public.payment_json(cur), 'invoice_status', null);
    end if;
    v_kind := 'request';
    v_expected := cur.required_target_usdc_base_units;
    v_min := cur.required_minimum_usdc_base_units;
    v_tol := 0;
  end if;

  if v_kind <> 'none' then
    v_result := case when p_actual_usdc >= v_min then 'paid' else 'underpaid' end;
  end if;
  v_evidence := jsonb_build_object(
    'target_kind', v_kind,
    'expected_usdc', v_expected::text,
    'actual_usdc', p_actual_usdc::text,
    'tolerance_bps', v_tol,
    'minimum_usdc', v_min::text,
    'excess_usdc', case when v_kind = 'none' then null else greatest(p_actual_usdc - v_expected, 0)::text end,
    'result', v_result,
    'verification', p_meta);

  update public.payments
     set verification_status = 'verified',
         output_amount_base_units = p_actual_usdc,
         output_usdc_value = p_actual_usdc,
         settlement_evidence = v_evidence,
         finalized_at = coalesce(finalized_at, now()),
         confirmed_at = coalesce(confirmed_at, now()),
         payment_status = 'confirmed',
         failure_code = null,
         failure_detail_safe = null
   where id = cur.id
   returning * into cur;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'settled', from_status, 'confirmed', p_meta || jsonb_build_object('actual_usdc', p_actual_usdc::text));

  if v_kind = 'invoice' then
    new_invoice_status := v_result;
    update public.invoices
       set consumed_by_payment_id = cur.id, status = new_invoice_status
     where id = inv.id;
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'invoice_' || new_invoice_status, 'confirmed', 'confirmed',
            jsonb_build_object(
              'target_usdc', v_expected::text,
              'minimum_usdc', v_min::text,
              'tolerance_bps', v_tol,
              'actual_usdc', p_actual_usdc::text,
              'excess_usdc', greatest(p_actual_usdc - v_expected, 0)::text));
  elsif v_kind = 'request' then
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'request_' || v_result, 'confirmed', 'confirmed',
            jsonb_build_object(
              'target_usdc', v_expected::text,
              'minimum_usdc', v_min::text,
              'actual_usdc', p_actual_usdc::text,
              'excess_usdc', greatest(p_actual_usdc - v_expected, 0)::text));
  end if;
  return jsonb_build_object('outcome', 'settled', 'payment', public.payment_json(cur), 'invoice_status', new_invoice_status,
                            'settlement_result', v_result, 'settlement', v_evidence);
end;
$$;

revoke all on function public.create_invoice(jsonb) from public, anon, authenticated;
revoke all on function public.create_payment(jsonb) from public, anon, authenticated;
revoke all on function public.settle_payment(text, numeric, jsonb) from public, anon, authenticated;
