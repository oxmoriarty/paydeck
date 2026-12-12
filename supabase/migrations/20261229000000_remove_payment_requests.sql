-- Consolidation checkpoint 1: standalone Payment Requests are removed, permanently.
--
-- The product has two payment shapes only: Normal Pay (a payer pays a Paydeck user by username or QR)
-- and Merchant Invoices. A payment request was a third, redundant shape. Nothing is preserved: no data
-- migration, no adapter, no redirect. Existing request rows are dropped, and payments that referenced
-- one lose that reference (the payment rows stay, with the shared engine unchanged).
--
-- Safe against objects applied in order: every function that mentioned a request is redefined first
-- (plpgsql bodies are not dependency tracked), then the schema objects are dropped with IF EXISTS in
-- dependency order.
--
-- It also enforces the consolidated invoice status model in the database:
--   draft -> open (Awaiting Payment) | cancelled
--   open -> processing | expired | cancelled | paid | underpaid
--   processing -> open | expired | paid | underpaid   (release of a failed attempt, or settlement)
--   paid, underpaid, expired, cancelled are final.
-- and one confirmed payment per invoice. Underpaid cannot be topped up: only an open invoice accepts a payment.

-- ---------------------------------------------------------------------------
-- 0. The one safety stop. It runs first so that, whether the file is applied as one transaction or
--    statement by statement, nothing has changed when it stops. Payment records are never deleted or
--    rewritten to resolve a duplicate: a person must review them.
-- ---------------------------------------------------------------------------

do $$
declare
  v_refs text;
begin
  select string_agg(r.reference, ', ' order by r.reference) into v_refs
    from (
      select i.reference
        from public.payments p
        join public.invoices i on i.id = p.invoice_id
       where p.payment_status = 'confirmed'
       group by i.reference
      having count(*) > 1
    ) r;
  if v_refs is not null then
    raise exception 'cannot enforce one confirmed payment per invoice: invoices with more than one confirmed payment: %. No changes were made. Review these payments, then re-apply.', v_refs
      using errcode = '23505';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Functions that mentioned payment requests, redefined without them
-- ---------------------------------------------------------------------------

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
     or new.invoice_id is distinct from old.invoice_id then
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

create or replace function public.enforce_payment_recipient_snapshot()
returns trigger
language plpgsql
as $$
declare
  v_snapshot text;
begin
  if new.invoice_id is not null then
    select i.recipient_wallet_address into v_snapshot from public.invoices i where i.id = new.invoice_id;
  else
    return new;
  end if;
  if v_snapshot is null or new.recipient_wallet_address is distinct from v_snapshot then
    raise exception 'payment recipient must match the recipient recorded on the invoice' using errcode = '23514';
  end if;
  return new;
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
    elsif new.payment_status in ('failed', 'expired') and new.failure_code is distinct from 'admin_verified_failed' then
      -- Release the invoice only if nothing else is in flight for it. A payment an admin closed as
      -- failed (admin_verified_failed) keeps the invoice held: funds may have arrived.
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

  return new;
end;
$$;

create or replace function public.create_payment(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.payments;
  inv public.invoices;
  v_invoice_id uuid := nullif(p->>'invoice_id', '')::uuid;
  v_recipient uuid := nullif(p->>'recipient_user_id', '')::uuid;
begin
  if v_invoice_id is not null then
    select * into inv from public.invoices where id = v_invoice_id for update;
    if not found or inv.merchant_user_id is distinct from v_recipient then
      return jsonb_build_object('rejected', 'invoice_unavailable');
    end if;
    if inv.status <> 'open' or inv.expires_at <= now() then
      return jsonb_build_object('rejected', 'invoice_unavailable');
    end if;
  end if;

  insert into public.payments (
    reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address,
    invoice_id, input_mint, input_token_program, input_amount_base_units,
    output_mint, output_token_program, jupiter_request_id, jupiter_router, recent_blockhash,
    last_valid_block_height, order_expires_at, order_transaction, quote, payment_status, verification_status,
    required_target_usdc_base_units, required_minimum_usdc_base_units
  ) values (
    p->>'reference', nullif(p->>'payer_user_id', '')::uuid, p->>'payer_wallet_address',
    v_recipient, p->>'recipient_wallet_address',
    v_invoice_id,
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

create or replace function public.record_submission(p_reference text, p_signature text, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
begin
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.payment_status <> 'awaiting_signature' then
    return jsonb_build_object('applied', false, 'payment', public.payment_json(cur));
  end if;

  if cur.invoice_id is not null then
    select * into inv from public.invoices where id = cur.invoice_id for update;
    if inv.status <> 'open' or inv.expires_at <= now()
       or exists (
         select 1 from public.payments o
          where o.invoice_id = inv.id and o.id <> cur.id
            and o.payment_status in ('submitted', 'confirming', 'requires_review', 'confirmed')
       ) then
      return jsonb_build_object('applied', false, 'blocked', 'invoice_unavailable', 'payment', public.payment_json(cur));
    end if;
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

create or replace function public.settle_payment(p_reference text, p_actual_usdc numeric, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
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
  end if;
  return jsonb_build_object('outcome', 'settled', 'payment', public.payment_json(cur), 'invoice_status', new_invoice_status,
                            'settlement_result', v_result, 'settlement', v_evidence);
end;
$$;

create or replace function public.payment_receipt(p_reference text)
returns jsonb
language plpgsql
stable
as $$
declare
  pay public.payments;
  inv public.invoices;
begin
  select * into pay from public.payments where reference = p_reference;
  if not found then
    return null;
  end if;
  select * into inv from public.invoices where id = pay.invoice_id;
  return jsonb_build_object(
    'payment', public.payment_json(pay) - 'order_transaction' - 'execute_evidence' - 'quote',
    'payer_username', (select p.username from public.profiles p where p.id = pay.payer_user_id),
    'recipient_username', (select p.username from public.profiles p where p.id = pay.recipient_user_id),
    'recipient_business_name', (select m.business_name from public.merchant_profiles m where m.user_id = pay.recipient_user_id),
    'invoice', case when inv.id is null then null else jsonb_build_object(
      'reference', inv.reference,
      'description', inv.description,
      'amount_minor', inv.amount_minor::text,
      'currency_code', inv.currency_code,
      'status', inv.status,
      'settlement_target_usdc_base_units', inv.settlement_target_usdc_base_units::text,
      'minimum_settlement_usdc_base_units', inv.minimum_settlement_usdc_base_units::text,
      'consumed_by_this_payment', inv.consumed_by_payment_id = pay.id,
      'excess_usdc_base_units', case when inv.consumed_by_payment_id = pay.id and pay.output_usdc_value is not null
        then greatest(pay.output_usdc_value - inv.settlement_target_usdc_base_units, 0)::text else null end
    ) end
  );
end;
$$;

create or replace function public.admin_review_queue(p_admin uuid, p_limit integer default 50)
returns jsonb
language plpgsql
stable
as $$
begin
  perform public.assert_payment_admin(p_admin);
  return (
    select coalesce(jsonb_agg(r order by r.updated_at), '[]'::jsonb) from (
      select p.reference,
             p.transaction_signature as signature,
             p.payer_wallet_address as sender,
             p.recipient_wallet_address as recipient,
             p.required_target_usdc_base_units::text as expected_usdc_base_units,
             p.required_minimum_usdc_base_units::text as minimum_usdc_base_units,
             p.output_usdc_value::text as detected_usdc_base_units,
             p.input_mint,
             p.input_amount_base_units::text as input_amount_base_units,
             p.output_mint as settlement_mint,
             case when p.invoice_id is not null then 'invoice' else 'username' end as payment_type,
             p.verification_status,
             p.failure_code as review_reason,
             p.last_attempt_at,
             p.last_error as last_attempt_outcome,
             p.reconcile_attempts,
             p.updated_at,
             d.action as latest_decision
        from public.payments p
        left join lateral (
          select x.action from public.payment_review_decisions x where x.payment_id = p.id order by x.created_at desc limit 1
        ) d on true
       where p.payment_status = 'requires_review'
       order by p.updated_at
       limit least(greatest(p_limit, 1), 200)
    ) r
  );
end;
$$;

create or replace function public.admin_review_detail(p_admin uuid, p_reference text)
returns jsonb
language plpgsql
stable
as $$
declare
  p public.payments;
begin
  perform public.assert_payment_admin(p_admin);
  select * into p from public.payments where reference = p_reference;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'payment', jsonb_build_object(
      'reference', p.reference,
      'status', p.payment_status,
      'verification_status', p.verification_status,
      'signature', p.transaction_signature,
      'sender', p.payer_wallet_address,
      'recipient', p.recipient_wallet_address,
      'input_mint', p.input_mint,
      'input_amount_base_units', p.input_amount_base_units::text,
      'settlement_mint', p.output_mint,
      'detected_usdc_base_units', p.output_usdc_value::text,
      'minimum_usdc_base_units', p.required_minimum_usdc_base_units::text,
      'target_usdc_base_units', p.required_target_usdc_base_units::text,
      'payment_type', case when p.invoice_id is not null then 'invoice' else 'username' end,
      'review_reason', p.failure_code,
      'jupiter_request_id', p.jupiter_request_id,
      'jupiter_router', p.jupiter_router,
      'execute_evidence', p.execute_evidence,
      'settlement_evidence', p.settlement_evidence,
      'submitted_at', p.submitted_at,
      'finalized_at', p.finalized_at,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'reconcile_state', p.reconcile_state,
      'reconcile_attempts', p.reconcile_attempts,
      'last_attempt_at', p.last_attempt_at,
      'last_error', p.last_error
    ),
    'events', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'event_type', e.event_type, 'from_status', e.from_status, 'to_status', e.to_status,
        'metadata', e.metadata, 'created_at', e.created_at) order by e.created_at, e.id), '[]'::jsonb)
        from public.payment_events e where e.payment_id = p.id
    ),
    'attempts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'attempt_no', a.attempt_no, 'trigger_source', a.trigger_source, 'outcome', a.outcome,
        'retryable', a.retryable, 'detail', a.detail, 'created_at', a.created_at) order by a.attempt_no), '[]'::jsonb)
        from public.payment_reconcile_attempts a where a.payment_id = p.id
    ),
    'decisions', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'admin_user_id', d.admin_user_id, 'action', d.action, 'previous_status', d.previous_status,
        'resulting_status', d.resulting_status, 'review_reason', d.review_reason, 'explanation', d.explanation,
        'evidence_refs', d.evidence_refs, 'detail', d.detail, 'created_at', d.created_at) order by d.created_at, d.id), '[]'::jsonb)
        from public.payment_review_decisions d where d.payment_id = p.id
    )
  );
end;
$$;


-- ---------------------------------------------------------------------------
-- 2. Drop the request schema objects
-- ---------------------------------------------------------------------------

drop function if exists public.list_payment_requests(uuid, integer);
drop function if exists public.get_payment_request(text);
drop function if exists public.create_payment_request(jsonb);
drop function if exists public.request_json(public.payment_requests);
drop trigger if exists payment_requests_recipient_snapshot on public.payment_requests;
drop function if exists public.snapshot_request_recipient();

-- Delete only the payment attempts that belonged to a removed request and never reached the chain:
-- status initiated, awaiting_signature, failed or expired, no transaction signature, no refund and no
-- admin review decision. Everything else (submitted, confirming, requires_review, confirmed, anything
-- with a signature) is kept and only loses the request reference when the column is dropped below.
-- payment_events is append only, so its guard is lifted for this one delete. The disable, the delete and
-- the enable run inside one DO block, which is a single statement: if the delete fails, the whole block
-- rolls back, including the trigger change, so the guard can never be left disabled.
do $$
begin
  alter table public.payment_events disable trigger payment_events_append_only;
  delete from public.payments p
   where p.payment_request_id is not null
     and p.payment_status in ('initiated', 'awaiting_signature', 'failed', 'expired')
     and p.transaction_signature is null
     and not exists (select 1 from public.refunds r where r.original_payment_id = p.id)
     and not exists (select 1 from public.payment_review_decisions d where d.payment_id = p.id);
  alter table public.payment_events enable trigger payment_events_append_only;
end;
$$;

-- Dropping the column also drops its foreign key and the indexes on it
-- (payments_request_idx, payments_one_confirmed_per_request).
drop index if exists public.payments_one_confirmed_per_request;
drop index if exists public.payments_request_idx;
alter table public.payments drop column if exists payment_request_id;

-- Policies, triggers, indexes and constraints go with the table.
drop table if exists public.payment_requests;

-- ---------------------------------------------------------------------------
-- 3. Consolidated invoice status model, enforced in the database
-- ---------------------------------------------------------------------------

create or replace function public.invoice_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
as $$
  select case p_from
    when 'draft' then p_to in ('open', 'cancelled')
    when 'open' then p_to in ('processing', 'expired', 'cancelled', 'paid', 'underpaid')
    when 'processing' then p_to in ('open', 'expired', 'paid', 'underpaid')
    else false
  end
$$;

create or replace function public.guard_invoice_transition()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status
     and not public.invoice_transition_allowed(old.status, new.status) then
    raise exception 'invalid invoice transition % -> %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists invoices_transition_guard on public.invoices;
create trigger invoices_transition_guard before update on public.invoices
  for each row execute function public.guard_invoice_transition();

-- One successful transaction per invoice. The invoice already points at one consuming payment; this makes
-- the rule explicit for the payment side as well.
create unique index if not exists payments_one_confirmed_per_invoice
  on public.payments (invoice_id) where invoice_id is not null and payment_status = 'confirmed';

revoke all on function public.invoice_transition_allowed(text, text) from public, anon, authenticated;
revoke all on function public.guard_invoice_transition() from public, anon, authenticated;
revoke all on function public.guard_payment_update() from public, anon, authenticated;
revoke all on function public.enforce_payment_recipient_snapshot() from public, anon, authenticated;
revoke all on function public.sync_after_payment_update() from public, anon, authenticated;
revoke all on function public.create_payment(jsonb) from public, anon, authenticated;
revoke all on function public.record_submission(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.settle_payment(text, numeric, jsonb) from public, anon, authenticated;
revoke all on function public.payment_receipt(text) from public, anon, authenticated;
revoke all on function public.admin_review_queue(uuid, integer) from public, anon, authenticated;
revoke all on function public.admin_review_detail(uuid, text) from public, anon, authenticated;
