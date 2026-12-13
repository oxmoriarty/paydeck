-- Email confirmed reset of the Paydeck passkey check, with a 48 hour wait. Additive only: nothing here changes or drops an
-- existing object. Apply it AFTER 20261231010000_passkey_send_check.sql.
--
-- Turning the check off normally needs a passkey assertion. If the passkey is lost, the owner can ask for a reset: a signed in
-- account with a fresh sign in (15 minutes) proves access to its registered email with a one time code, and the check then
-- switches off after 48 hours, like wallet recovery. The check stays ON and enforced during the wait, and the owner can cancel.
-- A stolen session alone cannot remove the protection: it also needs the email code and then outlasts a 48 hour warning email.
--
-- Completion turns the check off and deletes the account's passkey credentials. It changes nothing else.
-- The tables are server only (RLS on, no policy, no client privileges) and the functions are callable by the service role only.
-- The application treats a missing table or function as "not available" and hides the feature, so it works before this file is applied.

-- Proof that the signed in user just proved access to the registered email. One use, 15 minutes. Separate from the wallet
-- recovery proof so a code entered for one flow cannot start the other.
create table if not exists public.passkey_reset_email_checks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  verified_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index if not exists passkey_reset_email_checks_user_idx on public.passkey_reset_email_checks (user_id, verified_at desc);

create table if not exists public.passkey_reset_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- superseded: the check was already off or was changed after the request, so completion had nothing to do.
  status text not null default 'pending' check (status in ('pending', 'cancelled', 'completed', 'superseded')),
  requested_at timestamptz not null,
  completes_at timestamptz not null,
  email_verified_at timestamptz not null,
  cancelled_at timestamptz,
  completed_at timestamptz,
  request_notification text,
  completion_notification text,
  created_at timestamptz not null default now(),
  constraint passkey_reset_wait check (completes_at = requested_at + interval '48 hours')
);

-- At most one pending reset per account.
create unique index if not exists passkey_reset_one_pending on public.passkey_reset_requests (user_id) where status = 'pending';
create index if not exists passkey_reset_due_idx on public.passkey_reset_requests (completes_at) where status = 'pending';

alter table public.passkey_reset_email_checks enable row level security;
alter table public.passkey_reset_requests enable row level security;
revoke all on public.passkey_reset_email_checks, public.passkey_reset_requests from anon, authenticated;

create or replace function public.passkey_reset_record_email_check(p_user uuid, p_now timestamptz default now())
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  rid uuid;
begin
  insert into public.passkey_reset_email_checks (user_id, verified_at, expires_at)
  values (p_user, p_now, p_now + interval '15 minutes') returning id into rid;
  return rid;
end;
$$;

-- outcome: requested | not_enabled | already_pending | email_not_verified
create or replace function public.passkey_reset_request(p_user uuid, p_ip_hash text default null, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  check_id uuid;
  check_at timestamptz;
  req public.passkey_reset_requests;
begin
  -- Serializes requests of one account. The unique index is the second line of defense.
  perform pg_advisory_xact_lock(hashtextextended('passkey_reset:' || p_user::text, 0));
  if not coalesce((select s.send_check_enabled from public.passkey_settings s where s.user_id = p_user), false) then
    return jsonb_build_object('outcome', 'not_enabled');
  end if;
  if exists (select 1 from public.passkey_reset_requests r where r.user_id = p_user and r.status = 'pending') then
    return jsonb_build_object('outcome', 'already_pending');
  end if;
  select e.id, e.verified_at into check_id, check_at from public.passkey_reset_email_checks e
   where e.user_id = p_user and e.consumed_at is null and e.expires_at > p_now
   order by e.verified_at desc limit 1 for update;
  if check_id is null then
    return jsonb_build_object('outcome', 'email_not_verified');
  end if;
  update public.passkey_reset_email_checks set consumed_at = p_now where id = check_id;
  insert into public.passkey_reset_requests (user_id, requested_at, completes_at, email_verified_at)
  values (p_user, p_now, p_now + interval '48 hours', check_at) returning * into req;
  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user, 'passkey_reset_requested', p_ip_hash, jsonb_build_object('request_id', req.id, 'completes_at', req.completes_at));
  return jsonb_build_object('outcome', 'requested', 'request_id', req.id, 'completes_at', req.completes_at);
end;
$$;

-- outcome: cancelled | not_pending
create or replace function public.passkey_reset_cancel(p_user uuid, p_ip_hash text default null, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.passkey_reset_requests;
begin
  update public.passkey_reset_requests
     set status = 'cancelled', cancelled_at = p_now
   where user_id = p_user and status = 'pending'
   returning * into req;
  if not found then
    return jsonb_build_object('outcome', 'not_pending');
  end if;
  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user, 'passkey_reset_cancelled', p_ip_hash, jsonb_build_object('request_id', req.id));
  return jsonb_build_object('outcome', 'cancelled', 'request_id', req.id);
end;
$$;

-- Completion. Every condition is checked again under the request row lock, so concurrent completions and a completion racing
-- a cancel produce exactly one outcome and one set of audit rows.
-- outcome: completed | not_pending | not_due | superseded
create or replace function public.passkey_reset_complete(p_request_id uuid, p_ip_hash text default null, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.passkey_reset_requests;
  st public.passkey_settings;
  removed integer;
begin
  select * into req from public.passkey_reset_requests where id = p_request_id for update;
  if not found or req.status <> 'pending' then
    return jsonb_build_object('outcome', 'not_pending');
  end if;
  if p_now < req.completes_at then
    return jsonb_build_object('outcome', 'not_due', 'completes_at', req.completes_at);
  end if;
  select * into st from public.passkey_settings where user_id = req.user_id for update;
  -- The check was turned off already, or turned off and on again after the request: do not disable a newer setup.
  if not found or not st.send_check_enabled or st.updated_at > req.requested_at then
    update public.passkey_reset_requests set status = 'superseded', completed_at = p_now where id = req.id;
    insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
    values (req.user_id, 'passkey_reset_superseded', p_ip_hash, jsonb_build_object('request_id', req.id));
    return jsonb_build_object('outcome', 'superseded', 'user_id', req.user_id);
  end if;
  update public.passkey_settings set send_check_enabled = false, updated_at = p_now where user_id = req.user_id;
  delete from public.passkey_credentials where user_id = req.user_id;
  get diagnostics removed = row_count;
  update public.passkey_reset_requests set status = 'completed', completed_at = p_now where id = req.id;
  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (req.user_id, 'passkey_reset_completed', p_ip_hash, jsonb_build_object('request_id', req.id, 'credentials_removed', removed));
  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (req.user_id, 'passkey_check_disabled', p_ip_hash, jsonb_build_object('request_id', req.id, 'via', 'email_reset'));
  return jsonb_build_object('outcome', 'completed', 'user_id', req.user_id);
end;
$$;

-- Pending resets whose wait is over, oldest first.
create or replace function public.passkey_reset_due(p_now timestamptz default now(), p_limit integer default 50)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(x.id), '[]'::jsonb) from (
    select r.id from public.passkey_reset_requests r
     where r.status = 'pending' and r.completes_at <= p_now
     order by r.completes_at limit least(greatest(p_limit, 1), 200)
  ) x
$$;

-- The pending reset of the account (or null), for Settings. Also tells the app the migration is applied.
create or replace function public.passkey_reset_pending(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('id', r.id, 'requested_at', r.requested_at, 'completes_at', r.completes_at)
    from public.passkey_reset_requests r where r.user_id = p_user and r.status = 'pending'
$$;

create or replace function public.passkey_reset_user(p_request_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.user_id from public.passkey_reset_requests r where r.id = p_request_id
$$;

create or replace function public.passkey_reset_set_notification(p_request_id uuid, p_kind text, p_status text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_status not in ('sent', 'not_configured', 'failed') then
    raise exception 'invalid_status';
  end if;
  if p_kind = 'request' then
    update public.passkey_reset_requests set request_notification = p_status where id = p_request_id;
  elsif p_kind = 'completion' then
    update public.passkey_reset_requests set completion_notification = p_status where id = p_request_id;
  else
    raise exception 'invalid_kind';
  end if;
end;
$$;

revoke all on function public.passkey_reset_record_email_check(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_reset_request(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_reset_cancel(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_reset_complete(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.passkey_reset_due(timestamptz, integer) from public, anon, authenticated;
revoke all on function public.passkey_reset_pending(uuid) from public, anon, authenticated;
revoke all on function public.passkey_reset_user(uuid) from public, anon, authenticated;
revoke all on function public.passkey_reset_set_notification(uuid, text, text) from public, anon, authenticated;
grant execute on function public.passkey_reset_record_email_check(uuid, timestamptz) to service_role;
grant execute on function public.passkey_reset_request(uuid, text, timestamptz) to service_role;
grant execute on function public.passkey_reset_cancel(uuid, text, timestamptz) to service_role;
grant execute on function public.passkey_reset_complete(uuid, text, timestamptz) to service_role;
grant execute on function public.passkey_reset_due(timestamptz, integer) to service_role;
grant execute on function public.passkey_reset_pending(uuid) to service_role;
grant execute on function public.passkey_reset_user(uuid) to service_role;
grant execute on function public.passkey_reset_set_notification(uuid, text, text) to service_role;
