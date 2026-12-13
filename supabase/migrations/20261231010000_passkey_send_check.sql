-- Paydeck passkey check at Send (optional, off by default). Additive only: nothing here changes or drops an existing object.
-- Apply it AFTER 20261231000000_embedded_wallets.sql.
--
-- This is Paydeck's own WebAuthn check, separate from the passkey Openfort uses to recover an embedded wallet. When an
-- owner turns it on, sending (a payment or a refund from the Paydeck wallet) needs a fresh passkey assertion that the server
-- verifies against a single use challenge bound to the account and the payment. It protects the Send action, not the key.
--
-- All three tables are server only: RLS is on with no policy and the client roles have no privileges. The functions are
-- callable by the service role only. The application treats a missing table or function as "feature not available" and
-- changes nothing for any account, so it keeps working before this file is applied.

create table if not exists public.passkey_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  credential_id text not null unique,
  -- base64url SPKI DER public key reported by the browser at registration.
  public_key text not null,
  -- COSE algorithm: -7 ES256 or -257 RS256.
  algorithm integer not null check (algorithm in (-7, -257)),
  sign_count bigint not null default 0 check (sign_count >= 0),
  -- Set by the first successful assertion with this key. The check cannot be turned on without one.
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists passkey_credentials_user_idx on public.passkey_credentials (user_id);

create table if not exists public.passkey_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  purpose text not null check (purpose in ('register', 'enable', 'send', 'disable')),
  -- What the challenge is bound to: the payment reference or refund reference for 'send', empty otherwise.
  binding text not null default '',
  challenge_hash text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists passkey_challenges_user_idx on public.passkey_challenges (user_id, created_at desc);

create table if not exists public.passkey_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  send_check_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.passkey_credentials enable row level security;
alter table public.passkey_challenges enable row level security;
alter table public.passkey_settings enable row level security;
revoke all on public.passkey_credentials, public.passkey_challenges, public.passkey_settings from anon, authenticated;

-- State for one account: whether the check is on and how many credentials exist (and how many were proven).
create or replace function public.passkey_state(p_user uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'enabled', coalesce((select s.send_check_enabled from public.passkey_settings s where s.user_id = p_user), false),
    'credentials', (select count(*) from public.passkey_credentials c where c.user_id = p_user),
    'verified', (select count(*) from public.passkey_credentials c where c.user_id = p_user and c.verified_at is not null)
  )
$$;

-- Credential ids of an account, for allowCredentials.
create or replace function public.passkey_list_credentials(p_user uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(c.credential_id order by c.created_at), '[]'::jsonb)
    from public.passkey_credentials c where c.user_id = p_user
$$;

-- One credential of an account (or null). Another account's credential is never returned.
create or replace function public.passkey_get_credential(p_user uuid, p_credential_id text)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'credential_id', c.credential_id,
    'public_key', c.public_key,
    'algorithm', c.algorithm,
    'sign_count', c.sign_count,
    'verified', c.verified_at is not null
  )
  from public.passkey_credentials c
  where c.user_id = p_user and c.credential_id = p_credential_id
$$;

-- Stores a new challenge. Old expired or used challenges of the account are removed first, and at most 20 open ones are kept.
create or replace function public.passkey_issue_challenge(
  p_user uuid,
  p_purpose text,
  p_binding text,
  p_challenge_hash text,
  p_ttl_seconds integer,
  p_now timestamptz default now()
)
returns uuid
language plpgsql
as $$
declare
  new_id uuid;
begin
  if p_purpose is null or p_purpose not in ('register', 'enable', 'send', 'disable') then
    raise exception 'invalid_purpose';
  end if;
  if p_ttl_seconds is null or p_ttl_seconds < 10 or p_ttl_seconds > 600 then
    raise exception 'invalid_ttl';
  end if;
  delete from public.passkey_challenges
   where user_id = p_user and (expires_at < p_now - interval '1 hour' or consumed_at is not null and consumed_at < p_now - interval '1 hour');
  if (select count(*) from public.passkey_challenges where user_id = p_user and consumed_at is null and expires_at > p_now) >= 20 then
    return null;
  end if;
  insert into public.passkey_challenges (user_id, purpose, binding, challenge_hash, expires_at)
  values (p_user, p_purpose, coalesce(p_binding, ''), p_challenge_hash, p_now + make_interval(secs => p_ttl_seconds))
  returning id into new_id;
  return new_id;
end;
$$;

-- Single use. Returns true exactly once, and only for the account, purpose and binding it was issued for, before it expires.
-- It is consumed before the signature is checked, so a failed attempt cannot be retried against the same challenge.
create or replace function public.passkey_consume_challenge(
  p_id uuid,
  p_user uuid,
  p_purpose text,
  p_binding text,
  p_challenge_hash text,
  p_now timestamptz default now()
)
returns boolean
language plpgsql
as $$
declare
  hit uuid;
begin
  update public.passkey_challenges c
     set consumed_at = p_now
   where c.id = p_id
     and c.user_id = p_user
     and c.purpose = p_purpose
     and c.binding = coalesce(p_binding, '')
     and c.challenge_hash = p_challenge_hash
     and c.consumed_at is null
     and c.expires_at > p_now
  returning c.id into hit;
  return hit is not null;
end;
$$;

-- outcome: added | exists | limit
create or replace function public.passkey_add_credential(p_user uuid, p_credential_id text, p_public_key text, p_algorithm integer)
returns jsonb
language plpgsql
as $$
begin
  if (select count(*) from public.passkey_credentials where user_id = p_user) >= 3 then
    return jsonb_build_object('outcome', 'limit');
  end if;
  begin
    insert into public.passkey_credentials (user_id, credential_id, public_key, algorithm)
    values (p_user, p_credential_id, p_public_key, p_algorithm);
  exception when unique_violation then
    return jsonb_build_object('outcome', 'exists');
  end;
  return jsonb_build_object('outcome', 'added');
end;
$$;

-- Records a verified assertion: marks the credential proven and advances its counter. False when the credential is not the
-- account's or the counter went backwards (a cloned authenticator).
create or replace function public.passkey_record_assertion(p_user uuid, p_credential_id text, p_new_count bigint, p_now timestamptz default now())
returns boolean
language plpgsql
as $$
declare
  hit uuid;
begin
  update public.passkey_credentials c
     set sign_count = p_new_count, last_used_at = p_now, verified_at = coalesce(c.verified_at, p_now)
   where c.user_id = p_user
     and c.credential_id = p_credential_id
     and (p_new_count > c.sign_count or (p_new_count = 0 and c.sign_count = 0))
  returning c.id into hit;
  return hit is not null;
end;
$$;

-- Turns the check on or off. On needs a credential that already passed an assertion. Off removes the account's credentials,
-- so turning it on again registers a fresh passkey. outcome: enabled | disabled | no_verified_credential
create or replace function public.passkey_set_enabled(p_user uuid, p_enabled boolean, p_now timestamptz default now())
returns jsonb
language plpgsql
as $$
begin
  if p_enabled then
    if not exists (select 1 from public.passkey_credentials where user_id = p_user and verified_at is not null) then
      return jsonb_build_object('outcome', 'no_verified_credential');
    end if;
    insert into public.passkey_settings (user_id, send_check_enabled, updated_at) values (p_user, true, p_now)
    on conflict (user_id) do update set send_check_enabled = true, updated_at = p_now;
    return jsonb_build_object('outcome', 'enabled');
  end if;
  insert into public.passkey_settings (user_id, send_check_enabled, updated_at) values (p_user, false, p_now)
  on conflict (user_id) do update set send_check_enabled = false, updated_at = p_now;
  delete from public.passkey_credentials where user_id = p_user;
  return jsonb_build_object('outcome', 'disabled');
end;
$$;

revoke all on function public.passkey_state(uuid) from public, anon, authenticated;
revoke all on function public.passkey_list_credentials(uuid) from public, anon, authenticated;
revoke all on function public.passkey_get_credential(uuid, text) from public, anon, authenticated;
revoke all on function public.passkey_issue_challenge(uuid, text, text, text, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_consume_challenge(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_add_credential(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.passkey_record_assertion(uuid, text, bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_set_enabled(uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.passkey_state(uuid) to service_role;
grant execute on function public.passkey_list_credentials(uuid) to service_role;
grant execute on function public.passkey_get_credential(uuid, text) to service_role;
grant execute on function public.passkey_issue_challenge(uuid, text, text, text, integer, timestamptz) to service_role;
grant execute on function public.passkey_consume_challenge(uuid, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.passkey_add_credential(uuid, text, text, integer) to service_role;
grant execute on function public.passkey_record_assertion(uuid, text, bigint, timestamptz) to service_role;
grant execute on function public.passkey_set_enabled(uuid, boolean, timestamptz) to service_role;
