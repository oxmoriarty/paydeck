-- Makes the Personal to Merchant upgrade one way. Additive and idempotent: it only adds one trigger function and one trigger on
-- public.profiles. Apply it AFTER 20261231020000_passkey_reset.sql.
--
-- The app has no downgrade path (only the upgrade route). This closes the door in the database too: once an account is a merchant,
-- account_type cannot change back to personal, whoever runs the update. Every other change to profiles is untouched, and rows
-- that are already merchants stay as they are. The application does not depend on this file, so it works before it is applied.

create or replace function public.profiles_account_type_one_way() returns trigger
language plpgsql as $$
begin
  if old.account_type = 'merchant' and new.account_type is distinct from 'merchant' then
    raise exception 'A merchant account cannot be changed back to a personal account' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_account_type_one_way on public.profiles;
create trigger profiles_account_type_one_way before update of account_type on public.profiles
  for each row execute function public.profiles_account_type_one_way();
