-- Phase 6 (FEAT-007): internal Admin Review of payments in Requires Review.
--
-- * admin_users is the only source of admin authority. It is separate from profiles.account_type
--   (merchant or personal) and never reads client metadata or JWT claims. Rows are created by an
--   operator with the service role. No policy and no grant exist for anon or authenticated, so a
--   signed in merchant cannot read or write it through the API.
-- * payment_review_decisions is the append only audit log. Update, delete and truncate are rejected
--   by triggers. Every decision stores admin identity, action, previous and resulting state, the
--   review reason at the time, the explanation, evidence references and a timestamp.
-- * Nothing here sets a payment to confirmed. Verified successful re-opens the payment for the
--   shared independent verification (runReconcileAttempt, settle_payment). A decision whose
--   resulting state is confirmed is only accepted when the payment really is confirmed and verified.
-- * All functions are service role only and take the acting admin id, which they check again.

create table public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text,
  created_at timestamptz not null default now(),
  disabled_at timestamptz
);

alter table public.admin_users enable row level security;
revoke all on public.admin_users from anon, authenticated;

create table public.payment_review_decisions (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments (id),
  payment_reference text not null,
  admin_user_id uuid not null,
  action text not null check (action in ('verified_successful', 'verified_failed', 'unresolved', 'potentially_suspicious')),
  previous_status text not null,
  resulting_status text not null,
  review_reason text,
  explanation text not null check (char_length(explanation) between 10 and 2000),
  evidence_refs jsonb not null check (jsonb_typeof(evidence_refs) = 'array' and jsonb_array_length(evidence_refs) between 1 and 10),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index payment_review_decisions_payment_idx on public.payment_review_decisions (payment_id, created_at desc);

create trigger payment_review_decisions_append_only before update or delete on public.payment_review_decisions
  for each row execute function public.reject_mutation();
create trigger payment_review_decisions_no_truncate before truncate on public.payment_review_decisions
  for each statement execute function public.reject_mutation();

alter table public.payment_review_decisions enable row level security;
revoke all on public.payment_review_decisions from anon, authenticated;

create or replace function public.is_payment_admin(p_user uuid)
returns boolean
language sql
stable
as $$
  select p_user is not null and exists (
    select 1 from public.admin_users a where a.user_id = p_user and a.disabled_at is null
  )
$$;

create or replace function public.assert_payment_admin(p_user uuid)
returns void
language plpgsql
stable
as $$
begin
  if not public.is_payment_admin(p_user) then
    raise exception 'admin required' using errcode = '42501';
  end if;
end;
$$;

-- Queue: every payment in Requires Review, oldest first. Never returns order transactions or secrets.
create or replace function public.admin_review_queue(p_admin uuid, p_limit integer default 50)
returns jsonb
language plpgsql
stable
as $$
begin
  perform public.assert_payment_admin(p_admin);
  return (
    select coalesce(jsonb_agg(r order by r.updated_at), '[]'::jsonb) from (
      select p.reference,
             p.transaction_signature as signature,
             p.payer_wallet_address as sender,
             p.recipient_wallet_address as recipient,
             p.required_target_usdc_base_units::text as expected_usdc_base_units,
             p.required_minimum_usdc_base_units::text as minimum_usdc_base_units,
             p.output_usdc_value::text as detected_usdc_base_units,
             p.input_mint,
             p.input_amount_base_units::text as input_amount_base_units,
             p.output_mint as settlement_mint,
             case when p.invoice_id is not null then 'invoice'
                  when p.payment_request_id is not null then 'payment_request'
                  else 'username' end as payment_type,
             p.verification_status,
             p.failure_code as review_reason,
             p.last_attempt_at,
             p.last_error as last_attempt_outcome,
             p.reconcile_attempts,
             p.updated_at,
             d.action as latest_decision
        from public.payments p
        left join lateral (
          select x.action from public.payment_review_decisions x where x.payment_id = p.id order by x.created_at desc limit 1
        ) d on true
       where p.payment_status = 'requires_review'
       order by p.updated_at
       limit least(greatest(p_limit, 1), 200)
    ) r
  );
end;
$$;

create or replace function public.admin_review_detail(p_admin uuid, p_reference text)
returns jsonb
language plpgsql
stable
as $$
declare
  p public.payments;
begin
  perform public.assert_payment_admin(p_admin);
  select * into p from public.payments where reference = p_reference;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'payment', jsonb_build_object(
      'reference', p.reference,
      'status', p.payment_status,
      'verification_status', p.verification_status,
      'signature', p.transaction_signature,
      'sender', p.payer_wallet_address,
      'recipient', p.recipient_wallet_address,
      'input_mint', p.input_mint,
      'input_amount_base_units', p.input_amount_base_units::text,
      'settlement_mint', p.output_mint,
      'detected_usdc_base_units', p.output_usdc_value::text,
      'minimum_usdc_base_units', p.required_minimum_usdc_base_units::text,
      'target_usdc_base_units', p.required_target_usdc_base_units::text,
      'payment_type', case when p.invoice_id is not null then 'invoice'
                           when p.payment_request_id is not null then 'payment_request' else 'username' end,
      'review_reason', p.failure_code,
      'jupiter_request_id', p.jupiter_request_id,
      'jupiter_router', p.jupiter_router,
      'execute_evidence', p.execute_evidence,
      'settlement_evidence', p.settlement_evidence,
      'submitted_at', p.submitted_at,
      'finalized_at', p.finalized_at,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'reconcile_state', p.reconcile_state,
      'reconcile_attempts', p.reconcile_attempts,
      'last_attempt_at', p.last_attempt_at,
      'last_error', p.last_error
    ),
    'events', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'event_type', e.event_type, 'from_status', e.from_status, 'to_status', e.to_status,
        'metadata', e.metadata, 'created_at', e.created_at) order by e.created_at, e.id), '[]'::jsonb)
        from public.payment_events e where e.payment_id = p.id
    ),
    'attempts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'attempt_no', a.attempt_no, 'trigger_source', a.trigger_source, 'outcome', a.outcome,
        'retryable', a.retryable, 'detail', a.detail, 'created_at', a.created_at) order by a.attempt_no), '[]'::jsonb)
        from public.payment_reconcile_attempts a where a.payment_id = p.id
    ),
    'decisions', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'admin_user_id', d.admin_user_id, 'action', d.action, 'previous_status', d.previous_status,
        'resulting_status', d.resulting_status, 'review_reason', d.review_reason, 'explanation', d.explanation,
        'evidence_refs', d.evidence_refs, 'detail', d.detail, 'created_at', d.created_at) order by d.created_at, d.id), '[]'::jsonb)
        from public.payment_review_decisions d where d.payment_id = p.id
    )
  );
end;
$$;

-- Step 1 of a verification based decision. Only a payment in Requires Review can be re-opened, and
-- only into confirming (an allowed transition), where the shared verification path takes over.
create or replace function public.admin_reopen_for_verification(p_admin uuid, p_reference text)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  perform public.assert_payment_admin(p_admin);
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return jsonb_build_object('reopened', false, 'reason', 'not_found');
  end if;
  if cur.payment_status <> 'requires_review' then
    return jsonb_build_object('reopened', false, 'reason', 'not_in_review', 'status', cur.payment_status);
  end if;
  update public.payments
     set payment_status = 'confirming',
         reconcile_state = 'pending',
         next_retry_at = null,
         reconcile_lease_until = null
   where id = cur.id;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'admin_reverify', 'requires_review', 'confirming', jsonb_build_object('admin_user_id', p_admin));
  return jsonb_build_object('reopened', true, 'previous_failure_code', cur.failure_code);
end;
$$;

-- Step 3 when the verification stayed inconclusive: back to Requires Review with the earlier reason.
create or replace function public.admin_restore_review(p_admin uuid, p_reference text, p_failure_code text)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  perform public.assert_payment_admin(p_admin);
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.payment_status = 'confirming' then
    update public.payments
       set payment_status = 'requires_review',
           reconcile_state = 'review',
           next_retry_at = null,
           reconcile_lease_until = null,
           failure_code = coalesce(p_failure_code, failure_code)
     where id = cur.id
     returning * into cur;
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'admin_reverify_inconclusive', 'confirming', 'requires_review', jsonb_build_object('admin_user_id', p_admin));
  end if;
  return public.payment_json(cur);
end;
$$;

-- Verified failed, after verification still could not confirm the payment. Never touches invoices.
create or replace function public.admin_fail_reviewed_payment(p_admin uuid, p_reference text)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
begin
  perform public.assert_payment_admin(p_admin);
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return null;
  end if;
  if cur.payment_status = 'requires_review' then
    update public.payments
       set payment_status = 'failed',
           failure_code = 'admin_verified_failed',
           reconcile_state = 'resolved'
     where id = cur.id
     returning * into cur;
    insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
    values (cur.id, 'admin_verified_failed', 'requires_review', 'failed', jsonb_build_object('admin_user_id', p_admin));
  end if;
  return public.payment_json(cur);
end;
$$;

-- Appends the audit row. The resulting state must equal the payment's real current state, so a
-- caller cannot record a result that did not happen. Confirmed requires a verified payment.
create or replace function public.admin_record_review_decision(
  p_admin uuid,
  p_reference text,
  p_action text,
  p_previous_status text,
  p_resulting_status text,
  p_review_reason text,
  p_explanation text,
  p_evidence_refs jsonb,
  p_detail jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  row_id uuid;
begin
  perform public.assert_payment_admin(p_admin);
  select * into cur from public.payments where reference = p_reference for update;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'not_found');
  end if;
  if p_previous_status <> 'requires_review' then
    return jsonb_build_object('recorded', false, 'reason', 'invalid_transition');
  end if;
  if p_resulting_status <> cur.payment_status then
    return jsonb_build_object('recorded', false, 'reason', 'state_mismatch');
  end if;
  if p_resulting_status = 'confirmed' and (cur.verification_status <> 'verified' or cur.finalized_at is null) then
    return jsonb_build_object('recorded', false, 'reason', 'unverified_paid');
  end if;
  if (p_action in ('unresolved', 'potentially_suspicious') and p_resulting_status <> 'requires_review')
     or (p_action in ('verified_successful', 'verified_failed') and p_resulting_status not in ('requires_review', 'failed', 'confirmed')) then
    return jsonb_build_object('recorded', false, 'reason', 'invalid_transition');
  end if;
  insert into public.payment_review_decisions
    (payment_id, payment_reference, admin_user_id, action, previous_status, resulting_status, review_reason, explanation, evidence_refs, detail)
  values
    (cur.id, cur.reference, p_admin, p_action, p_previous_status, p_resulting_status, p_review_reason, p_explanation, p_evidence_refs, coalesce(p_detail, '{}'::jsonb))
  returning id into row_id;
  return jsonb_build_object('recorded', true, 'id', row_id);
end;
$$;

revoke all on function public.is_payment_admin(uuid) from public, anon, authenticated;
revoke all on function public.assert_payment_admin(uuid) from public, anon, authenticated;
revoke all on function public.admin_review_queue(uuid, integer) from public, anon, authenticated;
revoke all on function public.admin_review_detail(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_reopen_for_verification(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_restore_review(uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_fail_reviewed_payment(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_record_review_decision(uuid, text, text, text, text, text, text, jsonb, jsonb) from public, anon, authenticated;
