-- Paydeck foundation schema (DATABASE.md). Phase 1.
-- All tables have RLS enabled. Client roles (anon, authenticated) get the
-- minimum grants below. Server-only tables have RLS enabled with no policies
-- and no grants, so only the service role (which bypasses RLS) can use them.


-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  username_normalized text not null,
  account_type text not null check (account_type in ('personal', 'merchant')),
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_unique unique (username),
  constraint profiles_username_normalized_unique unique (username_normalized),
  constraint profiles_username_format check (username_normalized ~ '^[a-z0-9_]{3,20}$'),
  constraint profiles_username_matches check (lower(username) = username_normalized)
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- wallets (one verified wallet per account)
-- ---------------------------------------------------------------------------

create table public.wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles (id) on delete cascade,
  address text not null unique,
  chain text not null default 'solana-mainnet',
  verified_at timestamptz not null,
  wallet_standard_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint wallets_address_format check (address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')
);

create trigger wallets_updated_at before update on public.wallets
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- merchant_profiles
-- ---------------------------------------------------------------------------

create table public.merchant_profiles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  business_name text not null check (char_length(business_name) between 1 and 120),
  business_description text check (char_length(business_description) <= 500),
  support_email text,
  logo_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger merchant_profiles_updated_at before update on public.merchant_profiles
  for each row execute function public.set_updated_at();

-- Only merchant accounts may hold a merchant profile.
create or replace function public.enforce_merchant_account()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.profiles p where p.id = new.user_id and p.account_type = 'merchant'
  ) then
    raise exception 'merchant profile requires a merchant account' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger merchant_profiles_account_type before insert or update on public.merchant_profiles
  for each row execute function public.enforce_merchant_account();

-- ---------------------------------------------------------------------------
-- payment_requests
-- ---------------------------------------------------------------------------

create table public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  requester_user_id uuid not null references public.profiles (id) on delete cascade,
  payer_username text,
  amount_value numeric(38, 18) not null check (amount_value > 0),
  currency_code text not null,
  amount_mode text not null check (amount_mode in ('fiat', 'token')),
  description text check (char_length(description) <= 280),
  expires_at timestamptz not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger payment_requests_updated_at before update on public.payment_requests
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- invoices
-- ---------------------------------------------------------------------------

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  merchant_user_id uuid not null references public.profiles (id) on delete cascade,
  description text not null check (char_length(description) between 1 and 280),
  amount_minor bigint not null check (amount_minor > 0),
  currency_code text not null check (currency_code in ('NGN', 'USD', 'EUR')),
  settlement_target_usdc_base_units numeric(38, 0) not null check (settlement_target_usdc_base_units > 0),
  minimum_settlement_usdc_base_units numeric(38, 0) not null check (minimum_settlement_usdc_base_units > 0),
  status text not null default 'open',
  expires_at timestamptz not null,
  consumed_by_payment_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint invoices_minimum_le_target
    check (minimum_settlement_usdc_base_units <= settlement_target_usdc_base_units)
);

create trigger invoices_updated_at before update on public.invoices
  for each row execute function public.set_updated_at();

create or replace function public.enforce_invoice_merchant()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.profiles p where p.id = new.merchant_user_id and p.account_type = 'merchant'
  ) then
    raise exception 'invoices require a merchant account' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger invoices_merchant_account before insert on public.invoices
  for each row execute function public.enforce_invoice_merchant();

-- ---------------------------------------------------------------------------
-- payments
-- ---------------------------------------------------------------------------

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  payer_user_id uuid references public.profiles (id) on delete set null,
  payer_wallet_address text not null,
  recipient_user_id uuid references public.profiles (id) on delete set null,
  recipient_wallet_address text not null,
  invoice_id uuid references public.invoices (id),
  payment_request_id uuid references public.payment_requests (id),
  input_mint text not null,
  input_token_program text not null,
  input_amount_base_units numeric(38, 0),
  output_mint text not null,
  output_token_program text not null,
  output_amount_base_units numeric(38, 0),
  output_usdc_value numeric(38, 0),
  fiat_currency text,
  fiat_amount_minor bigint,
  jupiter_request_id text,
  transaction_signature text unique,
  payment_status text not null,
  verification_status text not null,
  submitted_at timestamptz,
  confirmed_at timestamptz,
  finalized_at timestamptz,
  failure_code text,
  failure_detail_safe text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger payments_updated_at before update on public.payments
  for each row execute function public.set_updated_at();

create index payments_payer_idx on public.payments (payer_user_id);
create index payments_recipient_idx on public.payments (recipient_user_id);
create index payments_invoice_idx on public.payments (invoice_id);

alter table public.invoices
  add constraint invoices_consumed_by_payment_fk
  foreign key (consumed_by_payment_id) references public.payments (id);

-- An invoice can be consumed by at most one payment.
create unique index invoices_consumed_by_payment_unique
  on public.invoices (consumed_by_payment_id) where consumed_by_payment_id is not null;

-- ---------------------------------------------------------------------------
-- payment_events (append only)
-- ---------------------------------------------------------------------------

create table public.payment_events (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments (id) on delete cascade,
  event_type text not null,
  from_status text,
  to_status text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index payment_events_payment_idx on public.payment_events (payment_id);

create or replace function public.reject_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '% is append only', tg_table_name using errcode = '42501';
end;
$$;

create trigger payment_events_append_only before update or delete on public.payment_events
  for each row execute function public.reject_mutation();

-- ---------------------------------------------------------------------------
-- refunds
-- ---------------------------------------------------------------------------

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  original_payment_id uuid not null references public.payments (id),
  merchant_user_id uuid not null references public.profiles (id) on delete cascade,
  recipient_wallet_address text not null,
  amount_usdc_base_units numeric(38, 0) not null check (amount_usdc_base_units > 0),
  transaction_signature text unique,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger refunds_updated_at before update on public.refunds
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- wallet_challenges (server only)
-- ---------------------------------------------------------------------------

create table public.wallet_challenges (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  nonce_hash text not null unique,
  domain text not null,
  purpose text not null check (purpose in ('signup', 'login', 'wallet-link')),
  user_id uuid references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index wallet_challenges_expiry_idx on public.wallet_challenges (expires_at);

-- ---------------------------------------------------------------------------
-- token_eligibility_snapshots (server only)
-- ---------------------------------------------------------------------------

create table public.token_eligibility_snapshots (
  id uuid primary key default gen_random_uuid(),
  mint_address text not null,
  coingecko_asset_id text,
  price_usd numeric(38, 18) not null,
  liquidity_usd numeric(38, 18) not null,
  volume_24h_usd numeric(38, 18) not null,
  market_data_at timestamptz not null,
  eligibility_status text not null,
  rejection_reasons jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index token_eligibility_mint_idx on public.token_eligibility_snapshots (mint_address, created_at desc);

-- ---------------------------------------------------------------------------
-- idempotency_records (server only)
-- ---------------------------------------------------------------------------

create table public.idempotency_records (
  id uuid primary key default gen_random_uuid(),
  scope text not null,
  idempotency_key text not null,
  request_hash text not null,
  response_reference text,
  created_at timestamptz not null default now(),
  constraint idempotency_scope_key_unique unique (scope, idempotency_key)
);

-- ---------------------------------------------------------------------------
-- audit_events (server only, append only)
-- ---------------------------------------------------------------------------

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid,
  event_type text not null,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_events_actor_idx on public.audit_events (actor_user_id, created_at desc);
create index audit_events_type_idx on public.audit_events (event_type, created_at desc);

create trigger audit_events_append_only before update or delete on public.audit_events
  for each row execute function public.reject_mutation();

-- ---------------------------------------------------------------------------
-- rate_limit_counters (server only)
-- ---------------------------------------------------------------------------

create table public.rate_limit_counters (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);

-- ---------------------------------------------------------------------------
-- Server-only functions
-- ---------------------------------------------------------------------------

-- Atomically consume a challenge. Returns the row only when the challenge exists,
-- matches wallet and purpose, is unexpired and unused. A second call returns nothing.
create or replace function public.consume_wallet_challenge(
  p_id uuid,
  p_nonce_hash text,
  p_wallet_address text,
  p_purpose text
)
returns public.wallet_challenges
language plpgsql
security invoker
as $$
declare
  result public.wallet_challenges;
begin
  update public.wallet_challenges c
     set consumed_at = now()
   where c.id = p_id
     and c.nonce_hash = p_nonce_hash
     and c.wallet_address = p_wallet_address
     and c.purpose = p_purpose
     and c.consumed_at is null
     and c.expires_at > now()
  returning c.* into result;
  return result;
end;
$$;

-- Fixed window rate limiter. Returns true when the call is allowed.
create or replace function public.consume_rate_limit(
  p_key text,
  p_window_seconds integer,
  p_max integer
)
returns boolean
language plpgsql
security invoker
as $$
declare
  win timestamptz;
  current_hits integer;
begin
  win := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters as r (key, window_start, hits)
  values (p_key, win, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits into current_hits;
  delete from public.rate_limit_counters where window_start < now() - interval '1 day';
  return current_hits <= p_max;
end;
$$;

revoke all on function public.consume_wallet_challenge(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.set_updated_at() from public;

-- ---------------------------------------------------------------------------
-- Grants. Start from nothing for client roles, then add narrowly.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (display_name, avatar_url) on public.profiles to authenticated;

grant select on public.wallets to authenticated;

grant select, insert on public.merchant_profiles to authenticated;
grant update (business_name, business_description, support_email, logo_url) on public.merchant_profiles to authenticated;

grant select, insert on public.payment_requests to authenticated;
grant update (description, expires_at) on public.payment_requests to authenticated;

grant select, insert on public.invoices to authenticated;
grant update (description, expires_at) on public.invoices to authenticated;

grant select on public.payments to authenticated;
grant select on public.payment_events to authenticated;
grant select, insert on public.refunds to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.wallets enable row level security;
alter table public.merchant_profiles enable row level security;
alter table public.payment_requests enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;
alter table public.payment_events enable row level security;
alter table public.refunds enable row level security;
alter table public.wallet_challenges enable row level security;
alter table public.token_eligibility_snapshots enable row level security;
alter table public.idempotency_records enable row level security;
alter table public.audit_events enable row level security;
alter table public.rate_limit_counters enable row level security;

-- profiles: signed-in users read username and display fields (email lives only in
-- auth.users and is never copied here). Users edit only their own permitted columns.
create policy profiles_select_authenticated on public.profiles
  for select to authenticated using (true);
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- wallets: owner reads their own row. Recipient resolution is server side only.
create policy wallets_select_own on public.wallets
  for select to authenticated using (user_id = auth.uid());

-- merchant_profiles: owner only. Public checkout uses a server side safe projection.
create policy merchant_profiles_select_own on public.merchant_profiles
  for select to authenticated using (user_id = auth.uid());
create policy merchant_profiles_insert_own on public.merchant_profiles
  for insert to authenticated with check (user_id = auth.uid());
create policy merchant_profiles_update_own on public.merchant_profiles
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- payment_requests: requester manages; the addressed payer may read.
create policy payment_requests_select on public.payment_requests
  for select to authenticated using (
    requester_user_id = auth.uid()
    or payer_username is not null and lower(payer_username) = (
      select p.username_normalized from public.profiles p where p.id = auth.uid()
    )
  );
create policy payment_requests_insert_own on public.payment_requests
  for insert to authenticated with check (requester_user_id = auth.uid());
create policy payment_requests_update_own on public.payment_requests
  for update to authenticated using (requester_user_id = auth.uid()) with check (requester_user_id = auth.uid());

-- invoices: merchant owner only. Guests have no table access.
create policy invoices_select_own on public.invoices
  for select to authenticated using (merchant_user_id = auth.uid());
create policy invoices_insert_own on public.invoices
  for insert to authenticated with check (
    merchant_user_id = auth.uid()
    and status = 'open'
    and consumed_by_payment_id is null
  );
create policy invoices_update_own on public.invoices
  for update to authenticated using (merchant_user_id = auth.uid()) with check (merchant_user_id = auth.uid());

-- payments: payer and recipient read. All writes are server side.
create policy payments_select_participant on public.payments
  for select to authenticated using (payer_user_id = auth.uid() or recipient_user_id = auth.uid());

-- payment_events: participants of the parent payment.
create policy payment_events_select_participant on public.payment_events
  for select to authenticated using (
    exists (
      select 1 from public.payments p
       where p.id = payment_events.payment_id
         and (p.payer_user_id = auth.uid() or p.recipient_user_id = auth.uid())
    )
  );

-- refunds: merchant owner of the original payment creates and reads; the refund
-- recipient (original payer) reads.
create policy refunds_select on public.refunds
  for select to authenticated using (
    merchant_user_id = auth.uid()
    or exists (
      select 1 from public.payments p
       where p.id = refunds.original_payment_id and p.payer_user_id = auth.uid()
    )
  );
create policy refunds_insert_merchant on public.refunds
  for insert to authenticated with check (
    merchant_user_id = auth.uid()
    and status = 'pending'
    and transaction_signature is null
    and exists (
      select 1 from public.payments p
       where p.id = refunds.original_payment_id and p.recipient_user_id = auth.uid()
    )
  );

-- wallet_challenges, token_eligibility_snapshots, idempotency_records, audit_events,
-- rate_limit_counters: RLS enabled with no policies. Service role only.
