-- Preferred display currency, stored on the account (profiles) instead of the browser.
--
-- Default and value for every existing account: USD. The allowed list mirrors FIAT in
-- src/lib/market/fx.ts (NGN, USD, EUR); a unit test keeps the two in step. The column is not in the
-- authenticated role's column grants (see foundation), so it is only changed through the server
-- function below, which re-validates the code.

alter table public.profiles
  add column if not exists preferred_currency text not null default 'USD';

alter table public.profiles drop constraint if exists profiles_preferred_currency_supported;
alter table public.profiles
  add constraint profiles_preferred_currency_supported check (preferred_currency in ('NGN', 'USD', 'EUR'));

-- Returns the currency code, or null when the account does not exist.
create or replace function public.get_preferred_currency(p_user uuid)
returns text
language sql
stable
as $$
  select preferred_currency from public.profiles where id = p_user
$$;

-- outcome: updated | invalid_currency | not_found
create or replace function public.set_preferred_currency(p_user uuid, p_currency text)
returns jsonb
language plpgsql
as $$
begin
  if p_currency is null or p_currency not in ('NGN', 'USD', 'EUR') then
    return jsonb_build_object('outcome', 'invalid_currency');
  end if;
  update public.profiles set preferred_currency = p_currency where id = p_user;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  return jsonb_build_object('outcome', 'updated', 'currency', p_currency);
end;
$$;

revoke all on function public.get_preferred_currency(uuid) from public, anon, authenticated;
revoke all on function public.set_preferred_currency(uuid, text) from public, anon, authenticated;
