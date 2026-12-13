-- Embedded wallets release. Additive only: nothing here changes or drops an existing object.
--
-- Part 1 (this file, checkpoint 2): the account default for what the recipient gets when the payer
-- pays with a token other than USDC.
--   send_as_is      the recipient gets the exact token the payer chose (default, direct transfer)
--   convert_usdc    the token is swapped to USDC through Jupiter first
-- The column is not in the authenticated role's column grants (see foundation), so it is only changed
-- through the server function below, which re-validates the value. The application treats a missing
-- column or function as 'send_as_is', so it keeps working before this file is applied.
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
