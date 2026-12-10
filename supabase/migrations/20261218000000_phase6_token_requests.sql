-- Phase 6 (FEAT-005): token denominated payment requests.
--
-- A request is denominated either in fiat (NGN, USD, EUR; the default) or in a token quantity. A token
-- request stores the mint, the decimals read from the chain at creation, and the requested amount as an
-- exact integer in base units. The USDC owed is NOT stored: it is recomputed from CoinGecko market data
-- each time a payer starts a payment, so a stale price can never be locked into a request.
--
-- The legacy USDC request (amount_mode 'token', currency 'USDC', no mint) stays valid. It needs no price.

alter table public.payment_requests
  add column token_mint text,
  add column token_decimals smallint,
  add column token_amount_base_units numeric(39, 0);

alter table public.payment_requests drop constraint payment_requests_currency_valid;
alter table public.payment_requests
  add constraint payment_requests_denomination_valid check (
    (
      amount_mode = 'fiat'
      and currency_code in ('NGN', 'USD', 'EUR')
      and token_mint is null and token_decimals is null and token_amount_base_units is null
    )
    or (
      amount_mode = 'token'
      and currency_code = 'USDC'
      and token_mint is null and token_decimals is null and token_amount_base_units is null
    )
    or (
      amount_mode = 'token'
      and token_mint is not null
      and token_mint ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
      and token_decimals is not null and token_decimals between 0 and 18
      and token_amount_base_units is not null and token_amount_base_units > 0
      and currency_code ~ '^[A-Za-z0-9._$-]{1,16}$'
    )
  );

create or replace function public.request_json(r public.payment_requests)
returns jsonb
language sql
stable
as $$
  select to_jsonb(r) || jsonb_build_object(
    'amount_value', r.amount_value::text,
    'token_amount_base_units', r.token_amount_base_units::text,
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
    token_mint, token_decimals, token_amount_base_units,
    description, expires_at, status
  ) values (
    p->>'reference', (p->>'requester_user_id')::uuid, nullif(p->>'payer_username', ''),
    (p->>'amount_value')::numeric, p->>'currency_code', p->>'amount_mode',
    nullif(p->>'token_mint', ''), nullif(p->>'token_decimals', '')::smallint,
    nullif(p->>'token_amount_base_units', '')::numeric,
    nullif(p->>'description', ''), (p->>'expires_at')::timestamptz, 'pending'
  ) returning * into created;
  return public.request_json(created);
end;
$$;

revoke all on function public.create_payment_request(jsonb) from public, anon, authenticated;
