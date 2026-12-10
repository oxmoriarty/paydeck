-- Final hardening (FEAT-003): two signature wallet replacement and 48 hour lost wallet recovery.
--
-- * Normal replacement needs two single use challenges, one signed by the CURRENT linked wallet and
--   one by the NEW wallet. Signatures are verified server side before this function runs. This
--   function re-checks that both challenges belong to the account and to the right addresses and
--   consumes both in the same transaction as the wallet swap. The old single signature
--   replace_wallet signature is dropped.
-- * Recovery never activates a wallet on request. It creates a pending request with a 48 hour
--   cooldown. Completion is a separate call that re-checks every condition. Merchant accounts also
--   need a recorded decision from an admin in admin_users. Admins can approve or reject a request but
--   no function here lets anyone set a wallet directly.
-- * Wallets keep their unique address constraint. Payments, refunds, invoices and payment requests
--   keep their own recipient snapshots, so none of them is touched by a replacement.
-- * Every function takes the current time as an optional argument so tests can move the clock.

alter table public.wallet_challenges drop constraint wallet_challenges_purpose_check;
alter table public.wallet_challenges add constraint wallet_challenges_purpose_check
  check (purpose in ('signup', 'login', 'wallet-link', 'wallet-replace-old', 'wallet-replace-new', 'wallet-recovery'));

drop function if exists public.replace_wallet(uuid, uuid, text, text, text, text);

create or replace function public.replace_wallet(
  p_user_id uuid,
  p_old_challenge_id uuid,
  p_old_nonce_hash text,
  p_new_challenge_id uuid,
  p_new_nonce_hash text,
  p_new_address text,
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
  cur public.wallets;
  old_id uuid;
  new_id uuid;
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
  if p_old_challenge_id = p_new_challenge_id then
    return jsonb_build_object('status', 'challenge_invalid');
  end if;

  -- Lock and validate both challenges before spending either, so a failure never burns one.
  select c.id into old_id from public.wallet_challenges c
   where c.id = p_old_challenge_id and c.nonce_hash = p_old_nonce_hash and c.wallet_address = cur.address
     and c.purpose = 'wallet-replace-old' and c.user_id = p_user_id and c.consumed_at is null and c.expires_at > p_now
   for update;
  select c.id into new_id from public.wallet_challenges c
   where c.id = p_new_challenge_id and c.nonce_hash = p_new_nonce_hash and c.wallet_address = p_new_address
     and c.purpose = 'wallet-replace-new' and c.user_id = p_user_id and c.consumed_at is null and c.expires_at > p_now
   for update;
  if old_id is null or new_id is null then
    return jsonb_build_object('status', 'challenge_invalid');
  end if;
  update public.wallet_challenges set consumed_at = p_now where id in (old_id, new_id);

  perform set_config('paydeck.wallet_replace', 'on', true);
  update public.wallets
     set address = p_new_address, verified_at = p_now, wallet_standard_name = p_wallet_name
   where id = cur.id;
  perform set_config('paydeck.wallet_replace', 'off', true);

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user_id, 'wallet_replaced', p_ip_hash,
          jsonb_build_object('old_address', cur.address, 'new_address', p_new_address, 'method', 'two_signature'));
  return jsonb_build_object('status', 'replaced');
end;
$$;

revoke all on function public.replace_wallet(uuid, uuid, text, uuid, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.replace_wallet(uuid, uuid, text, uuid, text, text, text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Recovery
-- ---------------------------------------------------------------------------

-- Proof that the signed in user just proved access to the registered email (Supabase Auth one time
-- code). One use, short lived.
create table public.wallet_recovery_email_checks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  verified_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index wallet_recovery_email_checks_user_idx on public.wallet_recovery_email_checks (user_id, verified_at desc);

create table public.wallet_recovery_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  old_address text not null,
  new_address text not null check (new_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  status text not null default 'pending' check (status in ('pending', 'cancelled', 'completed', 'rejected')),
  requested_at timestamptz not null,
  completes_at timestamptz not null,
  email_verified_at timestamptz not null,
  -- Public data only: the signed ownership message and the signature of the NEW wallet. No keys.
  proof_message text not null,
  proof_signature text not null,
  merchant_review_state text not null check (merchant_review_state in ('not_required', 'pending', 'approved', 'rejected')),
  cancelled_at timestamptz,
  completed_at timestamptz,
  rejected_reason text,
  request_notification text,
  completion_notification text,
  created_at timestamptz not null default now(),
  constraint wallet_recovery_cooldown check (completes_at = requested_at + interval '48 hours')
);

-- At most one active recovery request per account.
create unique index wallet_recovery_one_pending on public.wallet_recovery_requests (user_id) where status = 'pending';
create index wallet_recovery_due_idx on public.wallet_recovery_requests (completes_at) where status = 'pending';

-- Append only record of admin review of a merchant recovery. Evidence and an explanation are mandatory.
create table public.wallet_recovery_decisions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.wallet_recovery_requests (id),
  admin_user_id uuid not null,
  decision text not null check (decision in ('approved', 'rejected')),
  explanation text not null check (char_length(explanation) between 10 and 2000),
  evidence_refs jsonb not null check (jsonb_typeof(evidence_refs) = 'array' and jsonb_array_length(evidence_refs) between 1 and 10),
  created_at timestamptz not null
);
create trigger wallet_recovery_decisions_append_only before update or delete on public.wallet_recovery_decisions
  for each row execute function public.reject_mutation();
create trigger wallet_recovery_decisions_no_truncate before truncate on public.wallet_recovery_decisions
  for each statement execute function public.reject_mutation();

alter table public.wallet_recovery_email_checks enable row level security;
alter table public.wallet_recovery_requests enable row level security;
alter table public.wallet_recovery_decisions enable row level security;
revoke all on public.wallet_recovery_email_checks, public.wallet_recovery_requests, public.wallet_recovery_decisions from anon, authenticated;

create or replace function public.record_recovery_email_check(p_user_id uuid, p_now timestamptz default now())
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  rid uuid;
begin
  insert into public.wallet_recovery_email_checks (user_id, verified_at, expires_at)
  values (p_user_id, p_now, p_now + interval '15 minutes') returning id into rid;
  return rid;
end;
$$;

create or replace function public.request_wallet_recovery(
  p_user_id uuid,
  p_challenge_id uuid,
  p_nonce_hash text,
  p_new_address text,
  p_proof_message text,
  p_proof_signature text,
  p_ip_hash text default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cur public.wallets;
  chal_id uuid;
  check_id uuid;
  check_at timestamptz;
  is_merchant boolean;
  req public.wallet_recovery_requests;
begin
  -- The wallet row lock serializes concurrent requests for the same account.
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
  if exists (select 1 from public.wallet_recovery_requests r where r.user_id = p_user_id and r.status = 'pending') then
    return jsonb_build_object('status', 'already_pending');
  end if;

  select e.id, e.verified_at into check_id, check_at from public.wallet_recovery_email_checks e
   where e.user_id = p_user_id and e.consumed_at is null and e.expires_at > p_now
   order by e.verified_at desc limit 1 for update;
  if check_id is null then
    return jsonb_build_object('status', 'email_not_verified');
  end if;

  select c.id into chal_id from public.wallet_challenges c
   where c.id = p_challenge_id and c.nonce_hash = p_nonce_hash and c.wallet_address = p_new_address
     and c.purpose = 'wallet-recovery' and c.user_id = p_user_id and c.consumed_at is null and c.expires_at > p_now
   for update;
  if chal_id is null then
    return jsonb_build_object('status', 'challenge_invalid');
  end if;
  update public.wallet_challenges set consumed_at = p_now where id = chal_id;
  update public.wallet_recovery_email_checks set consumed_at = p_now where id = check_id;

  select p.account_type = 'merchant' into is_merchant from public.profiles p where p.id = p_user_id;
  insert into public.wallet_recovery_requests (
    user_id, old_address, new_address, requested_at, completes_at, email_verified_at,
    proof_message, proof_signature, merchant_review_state
  ) values (
    p_user_id, cur.address, p_new_address, p_now, p_now + interval '48 hours', check_at,
    p_proof_message, p_proof_signature, case when coalesce(is_merchant, false) then 'pending' else 'not_required' end
  ) returning * into req;

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user_id, 'wallet_recovery_requested', p_ip_hash,
          jsonb_build_object('request_id', req.id, 'old_address', cur.address, 'new_address', p_new_address,
                             'completes_at', req.completes_at, 'merchant_review', req.merchant_review_state));
  return jsonb_build_object('status', 'requested', 'request_id', req.id, 'completes_at', req.completes_at,
                            'merchant_review_state', req.merchant_review_state);
end;
$$;

create or replace function public.cancel_wallet_recovery(
  p_user_id uuid, p_request_id uuid, p_ip_hash text default null, p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.wallet_recovery_requests;
begin
  update public.wallet_recovery_requests
     set status = 'cancelled', cancelled_at = p_now
   where id = p_request_id and user_id = p_user_id and status = 'pending'
   returning * into req;
  if not found then
    return jsonb_build_object('status', 'not_pending');
  end if;
  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user_id, 'wallet_recovery_cancelled', p_ip_hash, jsonb_build_object('request_id', req.id));
  return jsonb_build_object('status', 'cancelled');
end;
$$;

-- Admin decision for a merchant recovery. Records evidence. The requester cannot review their own
-- request. Approval does not shorten the cooldown and does not move any wallet.
create or replace function public.review_wallet_recovery(
  p_admin uuid, p_request_id uuid, p_decision text, p_explanation text, p_evidence jsonb, p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.wallet_recovery_requests;
begin
  perform public.assert_payment_admin(p_admin);
  if p_decision not in ('approved', 'rejected') then
    return jsonb_build_object('status', 'invalid_decision');
  end if;
  select * into req from public.wallet_recovery_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if req.user_id = p_admin then
    return jsonb_build_object('status', 'own_request');
  end if;
  if req.status <> 'pending' or req.merchant_review_state <> 'pending' then
    return jsonb_build_object('status', 'not_reviewable');
  end if;
  insert into public.wallet_recovery_decisions (request_id, admin_user_id, decision, explanation, evidence_refs, created_at)
  values (req.id, p_admin, p_decision, p_explanation, p_evidence, p_now);
  if p_decision = 'approved' then
    update public.wallet_recovery_requests set merchant_review_state = 'approved' where id = req.id;
  else
    update public.wallet_recovery_requests
       set merchant_review_state = 'rejected', status = 'rejected', rejected_reason = 'admin_rejected' where id = req.id;
  end if;
  insert into public.audit_events (actor_user_id, event_type, metadata)
  values (p_admin, case when p_decision = 'approved' then 'wallet_recovery_review_approved' else 'wallet_recovery_review_rejected' end,
          jsonb_build_object('request_id', req.id, 'subject_user_id', req.user_id));
  return jsonb_build_object('status', p_decision);
end;
$$;

create or replace function public.admin_wallet_recovery_queue(p_admin uuid, p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_payment_admin(p_admin);
  return (
    select coalesce(jsonb_agg(x order by x.requested_at), '[]'::jsonb) from (
      select r.id, r.user_id, pr.username, mp.business_name, r.old_address, r.new_address, r.requested_at, r.completes_at,
             r.merchant_review_state
        from public.wallet_recovery_requests r
        join public.profiles pr on pr.id = r.user_id
        left join public.merchant_profiles mp on mp.user_id = r.user_id
       where r.status = 'pending' and r.merchant_review_state = 'pending'
       order by r.requested_at
       limit least(greatest(p_limit, 1), 200)
    ) x
  );
end;
$$;

-- Completion. Every check is made again here. The wallet only changes when all of them hold, in the
-- same transaction as the request state, audit rows and session revocation.
create or replace function public.complete_wallet_recovery(
  p_request_id uuid, p_ip_hash text default null, p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.wallet_recovery_requests;
  cur public.wallets;
begin
  select * into req from public.wallet_recovery_requests where id = p_request_id for update;
  if not found or req.status <> 'pending' then
    return jsonb_build_object('status', 'not_pending');
  end if;
  if p_now < req.completes_at then
    return jsonb_build_object('status', 'cooldown_active', 'completes_at', req.completes_at);
  end if;
  if req.merchant_review_state <> 'approved' and req.merchant_review_state <> 'not_required' then
    return jsonb_build_object('status', 'review_required');
  end if;

  select * into cur from public.wallets where user_id = req.user_id for update;
  if not found or cur.address <> req.old_address then
    update public.wallet_recovery_requests set status = 'rejected', rejected_reason = 'wallet_changed' where id = req.id;
    insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
    values (req.user_id, 'wallet_recovery_rejected', p_ip_hash, jsonb_build_object('request_id', req.id, 'reason', 'wallet_changed'));
    return jsonb_build_object('status', 'wallet_changed');
  end if;
  if exists (select 1 from public.wallets w where w.address = req.new_address) then
    update public.wallet_recovery_requests set status = 'rejected', rejected_reason = 'wallet_unavailable' where id = req.id;
    insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
    values (req.user_id, 'wallet_recovery_rejected', p_ip_hash, jsonb_build_object('request_id', req.id, 'reason', 'wallet_unavailable'));
    return jsonb_build_object('status', 'wallet_unavailable');
  end if;

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (req.user_id, 'wallet_recovery_approved', p_ip_hash,
          jsonb_build_object('request_id', req.id, 'basis', case when req.merchant_review_state = 'approved' then 'cooldown_and_admin_review' else 'cooldown' end));

  perform set_config('paydeck.wallet_replace', 'on', true);
  update public.wallets
     set address = req.new_address, verified_at = p_now, wallet_standard_name = null
   where id = cur.id;
  perform set_config('paydeck.wallet_replace', 'off', true);

  update public.wallet_recovery_requests set status = 'completed', completed_at = p_now where id = req.id;

  -- Sign every session of the account out. The table only exists on Supabase (auth schema).
  if to_regclass('auth.sessions') is not null then
    execute format('delete from auth.sessions where user_id = %L', req.user_id);
  end if;

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (req.user_id, 'wallet_recovery_completed', p_ip_hash,
          jsonb_build_object('request_id', req.id, 'old_address', req.old_address, 'new_address', req.new_address, 'sessions_revoked', true));
  return jsonb_build_object('status', 'completed', 'user_id', req.user_id, 'old_address', req.old_address, 'new_address', req.new_address);
end;
$$;

-- Requests that are past the cooldown and not waiting for a merchant review.
create or replace function public.due_wallet_recoveries(p_now timestamptz default now(), p_limit integer default 50)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(x.id), '[]'::jsonb) from (
    select r.id from public.wallet_recovery_requests r
     where r.status = 'pending' and r.completes_at <= p_now and r.merchant_review_state in ('approved', 'not_required')
     order by r.completes_at limit least(greatest(p_limit, 1), 200)
  ) x
$$;

create or replace function public.get_wallet_recovery_request(p_request_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(r) from public.wallet_recovery_requests r where r.id = p_request_id
$$;

-- The latest request for the account, for the settings page.
create or replace function public.latest_wallet_recovery(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('id', r.id, 'status', r.status, 'new_address', r.new_address, 'requested_at', r.requested_at,
                            'completes_at', r.completes_at, 'merchant_review_state', r.merchant_review_state,
                            'request_notification', r.request_notification)
    from public.wallet_recovery_requests r where r.user_id = p_user_id order by r.requested_at desc limit 1
$$;

create or replace function public.set_wallet_recovery_notification(p_request_id uuid, p_kind text, p_status text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_status not in ('sent', 'not_configured', 'failed') then
    raise exception 'invalid notification status';
  end if;
  if p_kind = 'request' then
    update public.wallet_recovery_requests set request_notification = p_status where id = p_request_id;
  elsif p_kind = 'completion' then
    update public.wallet_recovery_requests set completion_notification = p_status where id = p_request_id;
  else
    raise exception 'invalid notification kind';
  end if;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'record_recovery_email_check(uuid, timestamptz)',
    'request_wallet_recovery(uuid, uuid, text, text, text, text, text, timestamptz)',
    'cancel_wallet_recovery(uuid, uuid, text, timestamptz)',
    'review_wallet_recovery(uuid, uuid, text, text, jsonb, timestamptz)',
    'admin_wallet_recovery_queue(uuid, integer)',
    'complete_wallet_recovery(uuid, text, timestamptz)',
    'due_wallet_recoveries(timestamptz, integer)',
    'get_wallet_recovery_request(uuid)',
    'latest_wallet_recovery(uuid)',
    'set_wallet_recovery_notification(uuid, text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
