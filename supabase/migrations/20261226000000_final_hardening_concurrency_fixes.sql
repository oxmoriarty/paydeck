-- Final hardening (FEAT-006): fixes for races found by the real PostgreSQL concurrency suite
-- (tests/pg-concurrency, npm run pg:test).
--
-- 1. admin_release_failed_invoice deadlocked with record_submission. The release locked payment, then
--    invoice, then every OTHER payment of the invoice. record_submission and settle_payment lock their own
--    payment first and then the invoice, so a release and a late signing of a second order for the same
--    invoice waited on each other (SQLSTATE 40P01). The release no longer locks the other payments. It
--    holds the invoice lock, which create_payment and record_submission need to put a payment in flight,
--    so a plain read of the other payments is stable for the rest of the transaction.
--
-- 2. replace_wallet and complete_wallet_recovery checked "address is free" and then updated. Two accounts
--    moving to the same address at the same moment both passed the check, and the loser failed with a raw
--    unique violation. The data stayed correct (the unique constraint on wallets.address and the rollback
--    held), but callers got an error instead of the documented wallet_unavailable. The write now runs in a
--    sub transaction that turns the unique violation into wallet_unavailable, undoing the challenge
--    consumption (replace_wallet) or the approval audit row (complete_wallet_recovery). For recovery the
--    request is then rejected and audited, exactly as for an address that was already taken.
--
-- Function signatures are unchanged, so existing grants stay in place.

create or replace function public.admin_release_failed_invoice(
  p_admin uuid,
  p_reference text,
  p_signature text,
  p_expected_version text,
  p_reason text,
  p_evidence jsonb
)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
  prev_status text;
  final_status text;
  verdict text;
  row_id uuid;
begin
  perform public.assert_payment_admin(p_admin);
  if p_reason is null or char_length(btrim(p_reason)) < 10 or char_length(p_reason) > 2000 then
    raise exception 'reason required' using errcode = '23514';
  end if;
  if p_evidence is null or jsonb_typeof(p_evidence) <> 'object' then
    raise exception 'evidence required' using errcode = '23514';
  end if;

  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if cur.invoice_id is null then
    return jsonb_build_object('outcome', 'rejected', 'reason', 'not_an_invoice_payment');
  end if;
  select * into inv from public.invoices where id = cur.invoice_id for update;
  -- Other payments of the invoice are only read, never locked. Every writer that can put an invoice payment
  -- into flight (create_payment, record_submission) takes this invoice lock, so the set of in flight payments
  -- cannot change while this transaction holds it. Locking them here would take payment locks AFTER the
  -- invoice lock, the reverse of record_submission and settle_payment (payment, then invoice), and deadlock.

  -- Duplicate release (also a second admin racing the first): nothing to do, nothing written.
  if exists (select 1 from public.payment_events e where e.payment_id = cur.id and e.event_type = 'admin_failed_invoice_released') then
    return jsonb_build_object('outcome', 'already_released', 'invoice_status', inv.status);
  end if;

  verdict := case
    when inv.status in ('paid', 'underpaid') or inv.consumed_by_payment_id is not null then 'invoice_settled'
    when inv.status = 'cancelled' then 'invoice_cancelled'
    when inv.status <> 'processing' then 'invoice_not_held'
    when not (cur.payment_status = 'requires_review' or (cur.payment_status = 'failed' and cur.failure_code = 'admin_verified_failed'))
      then 'payment_not_releasable'
    when cur.payment_status = 'confirmed' or cur.verification_status = 'verified' or cur.finalized_at is not null
         or cur.settlement_evidence is not null or cur.output_usdc_value is not null
      then 'contradictory_success_evidence'
    when exists (select 1 from public.payments o where o.invoice_id = inv.id and o.id <> cur.id and o.payment_status = 'confirmed')
      then 'other_attempt_settled'
    when exists (select 1 from public.payments o where o.invoice_id = inv.id and o.id <> cur.id
                   and o.payment_status in ('initiated', 'awaiting_signature', 'submitted', 'confirming', 'requires_review'))
      then 'other_attempt_in_flight'
    when cur.transaction_signature is null or p_signature is null then 'no_signature'
    when cur.transaction_signature <> p_signature then 'signature_mismatch'
    when coalesce(p_evidence->>'conclusive', '') <> 'true' or coalesce(p_evidence->>'commitment', '') <> 'finalized'
         or coalesce(p_evidence->>'signature', '') <> cur.transaction_signature
         or coalesce(p_evidence->>'err', '') = ''
      then coalesce('evidence_' || nullif(p_evidence->>'reason', ''), 'evidence_not_conclusive')
    when p_expected_version is null or cur.updated_at is distinct from p_expected_version::timestamptz then 'stale_evidence'
    else null
  end;

  if verdict is not null then
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'admin_failed_invoice_release_rejected', cur.payment_status, cur.payment_status,
            jsonb_build_object('admin_user_id', p_admin, 'reason', verdict, 'explanation', left(p_reason, 2000),
                               'invoice_status', inv.status, 'evidence', p_evidence));
    return jsonb_build_object('outcome', 'rejected', 'reason', verdict);
  end if;

  prev_status := cur.payment_status;
  if cur.payment_status = 'requires_review' then
    update public.payments
       set payment_status = 'failed', failure_code = 'onchain_failure', reconcile_state = 'resolved'
     where id = cur.id
     returning * into cur;
  end if;
  -- The sync trigger may already have released the invoice. This only touches a still held one and never
  -- writes paid or underpaid, and expires_at is never changed.
  update public.invoices
     set status = case when expires_at <= now() then 'expired' else 'open' end
   where id = inv.id and status = 'processing';
  select status into final_status from public.invoices where id = inv.id;

  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'admin_failed_invoice_released', prev_status, cur.payment_status,
          jsonb_build_object('admin_user_id', p_admin, 'explanation', left(p_reason, 2000),
                             'invoice_status', final_status, 'evidence', p_evidence));
  insert into public.payment_review_decisions
    (payment_id, payment_reference, admin_user_id, action, previous_status, resulting_status, review_reason, explanation, evidence_refs, detail)
  values
    (cur.id, cur.reference, p_admin, 'invoice_released', prev_status, cur.payment_status, cur.failure_code, p_reason,
     jsonb_build_array('solana:tx:' || cur.transaction_signature),
     jsonb_build_object('invoice_status', final_status, 'evidence', p_evidence))
  returning id into row_id;
  return jsonb_build_object('outcome', 'released', 'invoice_status', final_status, 'decision_id', row_id);
end;
$$;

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
  -- The unique address constraint is the final arbiter when another account takes the same address at the
  -- same moment (the check above cannot see an uncommitted row). The sub transaction undoes the challenge
  -- consumption and the flag, and the caller gets wallet_unavailable instead of an error.
  begin
    update public.wallet_challenges set consumed_at = p_now where id in (old_id, new_id);
    perform set_config('paydeck.wallet_replace', 'on', true);
    update public.wallets
       set address = p_new_address, verified_at = p_now, wallet_standard_name = p_wallet_name
     where id = cur.id;
    perform set_config('paydeck.wallet_replace', 'off', true);
  exception when unique_violation then
    return jsonb_build_object('status', 'wallet_unavailable');
  end;

  insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
  values (p_user_id, 'wallet_replaced', p_ip_hash,
          jsonb_build_object('old_address', cur.address, 'new_address', p_new_address, 'method', 'two_signature'));
  return jsonb_build_object('status', 'replaced');
end;
$$;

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

  -- The unique address constraint is the final arbiter when another account takes the same address at the
  -- same moment (the check above cannot see an uncommitted row). The sub transaction undoes the approval
  -- audit row and the flag, then the request is rejected and audited like the earlier wallet_unavailable case.
  begin
    insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
    values (req.user_id, 'wallet_recovery_approved', p_ip_hash,
            jsonb_build_object('request_id', req.id, 'basis', case when req.merchant_review_state = 'approved' then 'cooldown_and_admin_review' else 'cooldown' end));
    perform set_config('paydeck.wallet_replace', 'on', true);
    update public.wallets
       set address = req.new_address, verified_at = p_now, wallet_standard_name = null
     where id = cur.id;
    perform set_config('paydeck.wallet_replace', 'off', true);
  exception when unique_violation then
    update public.wallet_recovery_requests set status = 'rejected', rejected_reason = 'wallet_unavailable' where id = req.id;
    insert into public.audit_events (actor_user_id, event_type, ip_hash, metadata)
    values (req.user_id, 'wallet_recovery_rejected', p_ip_hash, jsonb_build_object('request_id', req.id, 'reason', 'wallet_unavailable'));
    return jsonb_build_object('status', 'wallet_unavailable');
  end;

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
