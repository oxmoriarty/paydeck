-- Phase 6: wallet replacement.
-- The wallets row is both the connected wallet and the settlement wallet (recipient resolution reads
-- it server side). Payments, refunds and invoices store their own recipient and signer wallet
-- snapshots, so replacing the wallet never rewrites history.

-- Defense in depth. Client roles already have select only on wallets (no update grant). This trigger
-- additionally blocks any change to address or owner, including from service_role, unless the change
-- runs inside replace_wallet, which sets a transaction local flag.
create or replace function public.guard_wallet_mutation()
returns trigger
language plpgsql
as $$
begin
  if (new.address is distinct from old.address or new.user_id is distinct from old.user_id)
     and coalesce(current_setting('paydeck.wallet_replace', true), '') <> 'on' then
    raise exception 'wallet address changes only through replace_wallet' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger wallets_guard before update on public.wallets
  for each row execute function public.guard_wallet_mutation();

-- Atomically: lock the account's wallet, check the new address is free, consume the single use
-- wallet-link challenge bound to this account and the new address, replace the address, write the
-- audit row. Returns a status; every failure path returns before any write, and a late failure raises
-- and rolls the whole call back, so the challenge is never spent without the wallet changing.
create or replace function public.replace_wallet(
  p_user_id uuid,
  p_challenge_id uuid,
  p_nonce_hash text,
  p_new_address text,
  p_wallet_name text default null,
  p_ip_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cur public.wallets;
  chal_id uuid;
begin
  select * into cur from public.wallets where user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('status', 'no_wallet');
  end if;
  if cur.address = p_new_address then
    return jsonb_build_object('status', 'same_wallet');
  end if;
  if exists (select 1 from public.wallets w where w.address = p_new_address) then
    return jsonb_build_object('status', 'wallet_unavailable');
  end if;

  update public.wallet_challenges c
     set consumed_at = now()
   where c.id = p_challenge_id
     and c.nonce_hash = p_nonce_hash
     and c.wallet_address = p_new_address
     and c.purpose = 'wallet-link'
     and c.user_id = p_user_id
     and c.consumed_at is null
     and c.expires_at > now()
  returning c.id into chal_id;
  if chal_id is null then
    return jsonb_build_object('status', 'challenge_invalid');
  end if;

  perform set_config('paydeck.wallet_replace', 'on', true);
  update public.wallets
     set address = p_new_address,
         verified_at = now(),
         wallet_standard_name = p_wallet_name
   where id = cur.id;
  perform set_config('paydeck.wallet_replace', 'off', true);

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user_id, 'wallet_replaced', p_ip_hash,
          jsonb_build_object('old_address', cur.address, 'new_address', p_new_address));
  return jsonb_build_object('status', 'replaced');
end;
$$;

revoke all on function public.replace_wallet(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.replace_wallet(uuid, uuid, text, text, text, text) to service_role;
revoke all on function public.guard_wallet_mutation() from public;
