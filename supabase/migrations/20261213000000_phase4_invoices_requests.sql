-- Phase 4: payment requests, merchant invoices, guest checkout locking, sales and receipts.
-- All functions below are server only (service role). Clients never call them directly.
--
-- Invoice lifecycle (codes): open (Awaiting Payment) -> processing (a payment was submitted)
--   -> paid | underpaid (settle_payment) ; open -> expired (lazy, at expiry) ; open -> cancelled.
--   processing -> open | expired when the only in flight payment fails or expires without landing.
-- The Draft state exists in the status vocabulary but invoices are created open (see DECISIONS.md D-11).

-- ---------------------------------------------------------------------------
-- Constraints
-- ---------------------------------------------------------------------------

alter table public.payment_requests
  add constraint payment_requests_status_valid check (status in ('pending', 'paid', 'expired', 'cancelled')),
  add constraint payment_requests_currency_valid check (
    (amount_mode = 'fiat' and currency_code in ('NGN', 'USD', 'EUR'))
    or (amount_mode = 'token' and currency_code = 'USDC')
  );

create index payment_requests_requester_idx on public.payment_requests (requester_user_id);
create index payment_requests_payer_idx on public.payment_requests (lower(payer_username));
create index payments_request_idx on public.payments (payment_request_id);

-- ---------------------------------------------------------------------------
-- Invoice and request state follows payment state (triggers, so every code path is covered)
-- ---------------------------------------------------------------------------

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
    update public.payment_requests set status = 'paid' where id = new.payment_request_id and status = 'pending';
  end if;
  return new;
end;
$$;

create trigger payments_sync_after_update after update on public.payments
  for each row execute function public.sync_after_payment_update();

-- ---------------------------------------------------------------------------
-- Payment creation with invoice and request locking
-- ---------------------------------------------------------------------------

-- Same as Phase 3 plus: the invoice or request must be open, unexpired, owned by the recipient and
-- not already in flight. Returns {rejected: code} instead of a payment when it cannot be accepted.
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
    last_valid_block_height, order_expires_at, order_transaction, quote, payment_status, verification_status
  ) values (
    p->>'reference', nullif(p->>'payer_user_id', '')::uuid, p->>'payer_wallet_address',
    v_recipient, p->>'recipient_wallet_address',
    v_invoice_id, v_request_id,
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

-- Same as Phase 3 plus the one attempt rule. The invoice (or request) row lock serializes concurrent
-- submissions: the first one wins, the others are refused BEFORE anything is sent to Jupiter.
create or replace function public.record_submission(p_reference text, p_signature text, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
  req public.payment_requests;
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
  elsif cur.payment_request_id is not null then
    select * into req from public.payment_requests where id = cur.payment_request_id for update;
    if req.status <> 'pending' or req.expires_at <= now()
       or exists (
         select 1 from public.payments o
          where o.payment_request_id = req.id and o.id <> cur.id
            and o.payment_status in ('submitted', 'confirming', 'requires_review', 'confirmed')
       ) then
      return jsonb_build_object('applied', false, 'blocked', 'request_unavailable', 'payment', public.payment_json(cur));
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

-- ---------------------------------------------------------------------------
-- Invoices
-- ---------------------------------------------------------------------------

-- Full server side projection. Numeric values are text. The public projection is built in application
-- code from this and never includes the wallet or merchant identity beyond the business name.
create or replace function public.invoice_json(i public.invoices)
returns jsonb
language sql
stable
as $$
  select to_jsonb(i) || jsonb_build_object(
    'amount_minor', i.amount_minor::text,
    'settlement_target_usdc_base_units', i.settlement_target_usdc_base_units::text,
    'minimum_settlement_usdc_base_units', i.minimum_settlement_usdc_base_units::text,
    'merchant_username', (select p.username from public.profiles p where p.id = i.merchant_user_id),
    'business_name', (select m.business_name from public.merchant_profiles m where m.user_id = i.merchant_user_id),
    'merchant_wallet', (select w.address from public.wallets w where w.user_id = i.merchant_user_id)
  )
$$;

create or replace function public.get_invoice(p_reference text)
returns jsonb
language plpgsql
as $$
declare
  inv public.invoices;
begin
  -- Lazy expiry. Processing invoices are never expired: a submitted payment must still reconcile.
  update public.invoices set status = 'expired'
   where reference = p_reference and status = 'open' and expires_at <= now();
  select * into inv from public.invoices where reference = p_reference;
  if not found then
    return null;
  end if;
  return public.invoice_json(inv);
end;
$$;

create or replace function public.create_invoice(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.invoices;
begin
  insert into public.invoices (
    reference, merchant_user_id, description, amount_minor, currency_code,
    settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, status, expires_at
  ) values (
    p->>'reference', (p->>'merchant_user_id')::uuid, p->>'description', (p->>'amount_minor')::bigint,
    p->>'currency_code', (p->>'settlement_target_usdc_base_units')::numeric,
    (p->>'minimum_settlement_usdc_base_units')::numeric, 'open', (p->>'expires_at')::timestamptz
  ) returning * into created;
  return public.invoice_json(created);
end;
$$;

-- outcome: cancelled | in_flight | not_cancellable | not_found
create or replace function public.cancel_invoice(p_reference text, p_merchant uuid)
returns jsonb
language plpgsql
as $$
declare
  inv public.invoices;
begin
  select * into inv from public.invoices where reference = p_reference for update;
  if not found or inv.merchant_user_id <> p_merchant then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if inv.status = 'processing' then
    return jsonb_build_object('outcome', 'in_flight', 'invoice', public.invoice_json(inv));
  end if;
  if inv.status not in ('open', 'draft') or inv.expires_at <= now() and inv.status = 'open' then
    return jsonb_build_object('outcome', 'not_cancellable', 'invoice', public.invoice_json(inv));
  end if;
  update public.invoices set status = 'cancelled' where id = inv.id returning * into inv;
  return jsonb_build_object('outcome', 'cancelled', 'invoice', public.invoice_json(inv));
end;
$$;

-- ---------------------------------------------------------------------------
-- Payment requests
-- ---------------------------------------------------------------------------

create or replace function public.request_json(r public.payment_requests)
returns jsonb
language sql
stable
as $$
  select to_jsonb(r) || jsonb_build_object(
    'amount_value', r.amount_value::text,
    'requester_username', (select p.username from public.profiles p where p.id = r.requester_user_id),
    'requester_display_name', (select p.display_name from public.profiles p where p.id = r.requester_user_id),
    'requester_wallet', (select w.address from public.wallets w where w.user_id = r.requester_user_id)
  )
$$;

create or replace function public.create_payment_request(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.payment_requests;
begin
  insert into public.payment_requests (
    reference, requester_user_id, payer_username, amount_value, currency_code, amount_mode,
    description, expires_at, status
  ) values (
    p->>'reference', (p->>'requester_user_id')::uuid, nullif(p->>'payer_username', ''),
    (p->>'amount_value')::numeric, p->>'currency_code', p->>'amount_mode',
    nullif(p->>'description', ''), (p->>'expires_at')::timestamptz, 'pending'
  ) returning * into created;
  return public.request_json(created);
end;
$$;

create or replace function public.get_payment_request(p_reference text)
returns jsonb
language plpgsql
as $$
declare
  r public.payment_requests;
begin
  update public.payment_requests q set status = 'expired'
   where q.reference = p_reference and q.status = 'pending' and q.expires_at <= now()
     and not exists (
       select 1 from public.payments p
        where p.payment_request_id = q.id and p.payment_status in ('submitted', 'confirming', 'requires_review')
     );
  select * into r from public.payment_requests where reference = p_reference;
  if not found then
    return null;
  end if;
  return public.request_json(r);
end;
$$;

create or replace function public.list_payment_requests(p_user uuid, p_limit integer default 50)
returns jsonb
language plpgsql
as $$
declare
  uname text;
  result jsonb;
begin
  select username_normalized into uname from public.profiles where id = p_user;
  update public.payment_requests q set status = 'expired'
   where q.status = 'pending' and q.expires_at <= now()
     and (q.requester_user_id = p_user or lower(q.payer_username) = uname)
     and not exists (
       select 1 from public.payments p
        where p.payment_request_id = q.id and p.payment_status in ('submitted', 'confirming', 'requires_review')
     );
  select coalesce(jsonb_agg(public.request_json(r) - 'requester_wallet' order by r.created_at desc), '[]'::jsonb)
    into result
    from public.payment_requests r
   where r.id in (
     select q.id from public.payment_requests q
      where q.requester_user_id = p_user or lower(q.payer_username) = uname
      order by q.created_at desc limit p_limit
   );
  return result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Account upgrade (Personal to Merchant, one transaction)
-- ---------------------------------------------------------------------------

-- outcome: upgraded | already_merchant | not_found
create or replace function public.upgrade_to_merchant(p_user uuid, p_business_name text)
returns jsonb
language plpgsql
as $$
declare
  cur public.profiles;
begin
  select * into cur from public.profiles where id = p_user for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if cur.account_type = 'merchant' then
    return jsonb_build_object('outcome', 'already_merchant');
  end if;
  update public.profiles set account_type = 'merchant' where id = p_user;
  insert into public.merchant_profiles (user_id, business_name) values (p_user, p_business_name);
  return jsonb_build_object('outcome', 'upgraded');
end;
$$;

-- ---------------------------------------------------------------------------
-- Receipts, activity and the merchant sales dashboard
-- ---------------------------------------------------------------------------

create or replace function public.payment_receipt(p_reference text)
returns jsonb
language plpgsql
stable
as $$
declare
  pay public.payments;
  inv public.invoices;
  req public.payment_requests;
begin
  select * into pay from public.payments where reference = p_reference;
  if not found then
    return null;
  end if;
  select * into inv from public.invoices where id = pay.invoice_id;
  select * into req from public.payment_requests where id = pay.payment_request_id;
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
    ) end,
    'payment_request', case when req.id is null then null else jsonb_build_object(
      'reference', req.reference, 'description', req.description) end
  );
end;
$$;

create or replace function public.list_user_payments(p_user uuid, p_limit integer default 50)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) from (
    select p.reference,
           p.payment_status,
           p.created_at,
           case when p.payer_user_id = p_user then 'sent' else 'received' end as direction,
           p.output_usdc_value::text as received_usdc_base_units,
           p.input_mint,
           p.input_amount_base_units::text as input_amount_base_units,
           (select i.reference from public.invoices i where i.id = p.invoice_id) as invoice_reference,
           (select x.username from public.profiles x
             where x.id = case when p.payer_user_id = p_user then p.recipient_user_id else p.payer_user_id end) as counterparty_username
      from public.payments p
     where (p.payer_user_id = p_user or p.recipient_user_id = p_user)
       and p.payment_status <> 'initiated'
     order by p.created_at desc
     limit p_limit
  ) r
$$;

-- Sales for one merchant. Only verified, finalized payments count as received.
create or replace function public.merchant_sales(p_merchant uuid, p_limit integer default 50)
returns jsonb
language plpgsql
as $$
declare
  summary jsonb;
  items jsonb;
begin
  update public.invoices set status = 'expired'
   where merchant_user_id = p_merchant and status = 'open' and expires_at <= now();

  select jsonb_build_object(
    'received_usdc_base_units', coalesce(sum(p.output_usdc_value) filter (where p.payment_status = 'confirmed'), 0)::text,
    'confirmed_payments', count(*) filter (where p.payment_status = 'confirmed'),
    'needs_review', count(*) filter (where p.payment_status = 'requires_review'),
    'paid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'paid'),
    'underpaid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'underpaid'),
    'open_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status in ('open', 'processing')),
    'expired_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'expired'),
    'cancelled_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'cancelled')
  ) into summary
  from public.payments p where p.recipient_user_id = p_merchant;

  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) into items from (
    select i.reference,
           i.description,
           i.amount_minor::text as amount_minor,
           i.currency_code,
           i.status,
           i.expires_at,
           i.created_at,
           i.settlement_target_usdc_base_units::text as settlement_target_usdc_base_units,
           p.reference as payment_reference,
           p.output_usdc_value::text as received_usdc_base_units,
           case when p.output_usdc_value is not null
             then greatest(p.output_usdc_value - i.settlement_target_usdc_base_units, 0)::text else null end as excess_usdc_base_units
      from public.invoices i
      left join public.payments p on p.id = i.consumed_by_payment_id
     where i.merchant_user_id = p_merchant
     order by i.created_at desc
     limit p_limit
  ) r;

  return jsonb_build_object('summary', summary, 'invoices', items);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: server only
-- ---------------------------------------------------------------------------

revoke all on function public.sync_after_payment_update() from public, anon, authenticated;
revoke all on function public.create_payment(jsonb) from public, anon, authenticated;
revoke all on function public.record_submission(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.invoice_json(public.invoices) from public, anon, authenticated;
revoke all on function public.get_invoice(text) from public, anon, authenticated;
revoke all on function public.create_invoice(jsonb) from public, anon, authenticated;
revoke all on function public.cancel_invoice(text, uuid) from public, anon, authenticated;
revoke all on function public.request_json(public.payment_requests) from public, anon, authenticated;
revoke all on function public.create_payment_request(jsonb) from public, anon, authenticated;
revoke all on function public.get_payment_request(text) from public, anon, authenticated;
revoke all on function public.list_payment_requests(uuid, integer) from public, anon, authenticated;
revoke all on function public.upgrade_to_merchant(uuid, text) from public, anon, authenticated;
revoke all on function public.payment_receipt(text) from public, anon, authenticated;
revoke all on function public.list_user_payments(uuid, integer) from public, anon, authenticated;
revoke all on function public.merchant_sales(uuid, integer) from public, anon, authenticated;
