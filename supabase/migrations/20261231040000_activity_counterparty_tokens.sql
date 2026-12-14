-- Activity: counterparty wallet address and the paying token's identity.
--
-- Additive and idempotent. Apply it AFTER 20261231030000_merchant_one_way.sql.
--
--  * payments gets three nullable columns, input_symbol, input_name and input_decimals. They describe the token the payer
--    paid with. create_payment now stores them when the application sends them (new payments only). Older rows keep null
--    and the application looks those up at page load.
--  * list_user_payments returns the same fields as before plus counterparty_address (the other side's wallet: the recipient
--    wallet when the user is the payer, the payer wallet when the user is the recipient) and input_symbol, input_name and
--    input_decimals. It returns the address only, never an email or a user id. The wallet is already public on chain and
--    shown on the receipt. The function stays language sql, stable, with the same arguments and the same grants.
--  * The three columns can be filled once (null to a value) and never changed after that. The existing guard on
--    payer_wallet_address, input_mint and the other order fields is not touched.
--
-- The application does not depend on this file: before it is applied the activity JSON simply lacks the new fields and the
-- page falls back to username or "Guest wallet" and to looking the token up.

alter table public.payments add column if not exists input_symbol text check (input_symbol is null or char_length(input_symbol) between 1 and 64);
alter table public.payments add column if not exists input_name text check (input_name is null or char_length(input_name) between 1 and 128);
alter table public.payments add column if not exists input_decimals smallint check (input_decimals is null or input_decimals between 0 and 30);

create or replace function public.guard_payment_input_token() returns trigger
language plpgsql as $$
begin
  if (old.input_symbol is not null and new.input_symbol is distinct from old.input_symbol)
     or (old.input_name is not null and new.input_name is distinct from old.input_name)
     or (old.input_decimals is not null and new.input_decimals is distinct from old.input_decimals) then
    raise exception 'payment input token details are immutable once set' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_payment_input_token on public.payments;
create trigger guard_payment_input_token before update on public.payments
  for each row execute function public.guard_payment_input_token();

-- Same as the version from migration 20261229000000, plus the three input token columns.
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
    required_target_usdc_base_units, required_minimum_usdc_base_units,
    input_symbol, input_name, input_decimals
  ) values (
    p->>'reference', nullif(p->>'payer_user_id', '')::uuid, p->>'payer_wallet_address',
    v_recipient, p->>'recipient_wallet_address',
    v_invoice_id,
    p->>'input_mint', p->>'input_token_program', (p->>'input_amount_base_units')::numeric,
    p->>'output_mint', p->>'output_token_program', p->>'jupiter_request_id', p->>'jupiter_router',
    p->>'recent_blockhash', nullif(p->>'last_valid_block_height', '')::numeric,
    (p->>'order_expires_at')::timestamptz, p->>'order_transaction', p->'quote',
    'initiated', 'unverified',
    nullif(p->>'required_target_usdc_base_units', '')::numeric, nullif(p->>'required_minimum_usdc_base_units', '')::numeric,
    nullif(left(p->>'input_symbol', 64), ''), nullif(left(p->>'input_name', 128), ''),
    case when (p->>'input_decimals') ~ '^[0-9]{1,2}$' and (p->>'input_decimals')::integer <= 30 then (p->>'input_decimals')::smallint else null end
  ) returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'order_created', null, 'initiated', '{}'::jsonb);
  update public.payments set payment_status = 'awaiting_signature' where id = created.id returning * into created;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (created.id, 'awaiting_signature', 'initiated', 'awaiting_signature', '{}'::jsonb);
  return public.payment_json(created);
end;
$$;

-- Same as 20261231000000_embedded_wallets.sql, with four fields added at the end of each row.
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
             where x.id = case when p.payer_user_id = p_user then p.recipient_user_id else p.payer_user_id end) as counterparty_username,
           case when p.payer_user_id = p_user then p.recipient_wallet_address else p.payer_wallet_address end as counterparty_address,
           p.input_symbol,
           p.input_name,
           p.input_decimals::integer as input_decimals
      from public.payments p
     where (p.payer_user_id = p_user or p.recipient_user_id = p_user)
       and p.payment_status <> 'initiated'
     order by p.created_at desc
     limit p_limit
  ) r
$$;

revoke all on function public.guard_payment_input_token() from public, anon, authenticated;
revoke all on function public.create_payment(jsonb) from public, anon, authenticated;
revoke all on function public.list_user_payments(uuid, integer) from public, anon, authenticated;
