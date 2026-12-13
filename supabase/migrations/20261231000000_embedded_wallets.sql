-- Embedded wallets release. Additive only: nothing here changes or drops an existing object.
--
-- Part 1 (this file, checkpoint 2): the account default for what the recipient gets when the payer
-- pays with a token other than USDC.
--   send_as_is      the recipient gets the exact token the payer chose (default, direct transfer)
--   convert_usdc    the token is swapped to USDC through Jupiter first
-- The column is not in the authenticated role's column grants (see foundation), so it is only changed
-- through the server function below, which re-validates the value. The application treats a missing
-- column or function as 'convert_usdc' and refuses Send as is, so it keeps working before this file is applied.
-- Later parts of the same release append their objects to this file before it is applied.

alter table public.profiles
  add column if not exists recipient_gets_default text not null default 'send_as_is';

alter table public.profiles drop constraint if exists profiles_recipient_gets_default_supported;
alter table public.profiles
  add constraint profiles_recipient_gets_default_supported check (recipient_gets_default in ('send_as_is', 'convert_usdc'));

-- Returns the stored value, or null when the account does not exist.
create or replace function public.get_recipient_gets_default(p_user uuid)
returns text
language sql
stable
as $$
  select recipient_gets_default from public.profiles where id = p_user
$$;

-- outcome: updated | invalid_value | not_found
create or replace function public.set_recipient_gets_default(p_user uuid, p_value text)
returns jsonb
language plpgsql
as $$
begin
  if p_value is null or p_value not in ('send_as_is', 'convert_usdc') then
    return jsonb_build_object('outcome', 'invalid_value');
  end if;
  update public.profiles set recipient_gets_default = p_value where id = p_user;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  return jsonb_build_object('outcome', 'updated', 'value', p_value);
end;
$$;

revoke all on function public.get_recipient_gets_default(uuid) from public, anon, authenticated;
revoke all on function public.set_recipient_gets_default(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Send as is amounts are token base units, not USDC
--
-- payments.output_usdc_value holds the verified amount the recipient received. For a swap or a direct USDC
-- transfer that is USDC (6 decimals). For a Send as is payment (jupiter_router = 'direct_token') it is the
-- exact token amount in that token's own base units, and output_mint is that token. The functions below
-- used to present it as USDC and to add it into USDC totals. They now:
--   * return output_mint (plus output_symbol and output_decimals for Send as is, from the stored quote)
--     so a reader can format the amount by its token,
--   * leave Send as is payments out of every USDC total (they are counted separately),
--   * refuse to offer a refund as USDC for a Send as is payment.
-- Field names are unchanged, so the application works the same before and after this part is applied.
-- It treats a missing output_mint as USDC.
-- ---------------------------------------------------------------------------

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
           p.output_mint,
           case when p.jupiter_router = 'direct_token' then p.quote->'sendAsIs'->>'symbol' else null end as output_symbol,
           case when p.jupiter_router = 'direct_token' and (p.quote->'sendAsIs'->>'decimals') ~ '^[0-9]{1,2}$' then (p.quote->'sendAsIs'->>'decimals')::integer else null end as output_decimals,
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

-- Same as before, except the USDC total skips Send as is payments, which are reported in
-- sent_as_is_payments. Invoice rows also carry output_mint.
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
    'received_usdc_base_units', coalesce(sum(p.output_usdc_value) filter (
      where p.payment_status = 'confirmed' and p.jupiter_router is distinct from 'direct_token'), 0)::text,
    'confirmed_payments', count(*) filter (where p.payment_status = 'confirmed'),
    'sent_as_is_payments', count(*) filter (where p.payment_status = 'confirmed' and p.jupiter_router = 'direct_token'),
    'needs_review', count(*) filter (where p.payment_status = 'requires_review'),
    'paid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'paid'),
    'underpaid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'underpaid'),
    'open_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = any (array['open', 'processing'])),
    'draft_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'draft'),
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
           p.output_mint,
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

-- Same as before, except a Send as is payment has nothing refundable as USDC, and output_mint is returned.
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
    'output_mint', pay.output_mint,
    'refunded_usdc_base_units', (
      select coalesce(sum(r.amount_usdc_base_units), 0)::text from public.refunds r
       where r.original_payment_id = pay.id and r.status = 'confirmed'),
    'refundable_usdc_base_units', case
      when pay.payment_status = 'confirmed' and pay.verification_status = 'verified' and pay.output_usdc_value is not null
           and pay.jupiter_router is distinct from 'direct_token'
        then greatest(pay.output_usdc_value - public.refund_reserved(pay.id), 0)::text else '0' end,
    'refunds', items
  );
end;
$$;

-- Admin review: settlement_mint was already returned; the symbol and decimals of a Send as is token are added so
-- detected_usdc_base_units can be shown in the token it is measured in.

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
             case when p.jupiter_router = 'direct_token' then p.quote->'sendAsIs'->>'symbol' else null end as settlement_symbol,
             case when p.jupiter_router = 'direct_token' and (p.quote->'sendAsIs'->>'decimals') ~ '^[0-9]{1,2}$' then (p.quote->'sendAsIs'->>'decimals')::integer else null end as settlement_decimals,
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
      'settlement_symbol', case when p.jupiter_router = 'direct_token' then p.quote->'sendAsIs'->>'symbol' else null end,
      'settlement_decimals', case when p.jupiter_router = 'direct_token' and (p.quote->'sendAsIs'->>'decimals') ~ '^[0-9]{1,2}$' then (p.quote->'sendAsIs'->>'decimals')::integer else null end,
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

revoke all on function public.list_user_payments(uuid, integer) from public, anon, authenticated;
revoke all on function public.merchant_sales(uuid, integer) from public, anon, authenticated;
revoke all on function public.payment_refunds(text) from public, anon, authenticated;
revoke all on function public.admin_review_queue(uuid, integer) from public, anon, authenticated;
revoke all on function public.admin_review_detail(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Part 4: wallet kind (external or embedded)
--
-- wallets.wallet_kind records how the account's one wallet is held:
--   external   a wallet app the person already has (Wallet Standard). The default, and what every existing row is.
--   embedded   a Solana wallet created inside Paydeck by the embedded wallet provider (Openfort).
-- The kind decides which signer the browser uses and whether the 48 hour lost wallet recovery applies (external
-- only; the embedded wallet provider handles recovery of embedded wallets). It never changes who may receive money: the address stays
-- unique and bound through the same signature proof as before. The application reads a missing column as
-- 'external' and hides the Create a wallet option, so it keeps working before this part is applied.
-- Client roles have select only on wallets, so the column is changed only through the functions below.

alter table public.wallets
  add column if not exists wallet_kind text not null default 'external';

alter table public.wallets drop constraint if exists wallets_wallet_kind_supported;
alter table public.wallets
  add constraint wallets_wallet_kind_supported check (wallet_kind = any (array['external', 'embedded']));

-- Replacement that also sets the kind of the new wallet, in the same transaction as the swap.
-- Returns the same status values as replace_wallet.
create or replace function public.replace_wallet_with_kind(
  p_user_id uuid,
  p_old_challenge_id uuid,
  p_old_nonce_hash text,
  p_new_challenge_id uuid,
  p_new_nonce_hash text,
  p_new_address text,
  p_new_kind text,
  p_wallet_name text default null,
  p_ip_hash text default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
begin
  if p_new_kind is null or p_new_kind <> all (array['external', 'embedded']) then
    return jsonb_build_object('status', 'challenge_invalid');
  end if;
  result := public.replace_wallet(
    p_user_id, p_old_challenge_id, p_old_nonce_hash, p_new_challenge_id, p_new_nonce_hash,
    p_new_address, p_wallet_name, p_ip_hash, p_now);
  if result ->> 'status' = 'replaced' then
    update public.wallets set wallet_kind = p_new_kind where user_id = p_user_id;
  end if;
  return result;
end;
$$;

revoke all on function public.replace_wallet_with_kind(uuid, uuid, text, uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.replace_wallet_with_kind(uuid, uuid, text, uuid, text, text, text, text, text, timestamptz) to service_role;

-- create_refund: a Send as is payment (direct_token) stores token units in output_usdc_value, so it can never be refunded as USDC.
-- The application already blocks it. This repeats the rule in the function as defense in depth. Same signature, so grants are kept.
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
     or pay.output_usdc_value is null or pay.output_usdc_value <= 0
     or pay.jupiter_router = 'direct_token' then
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
