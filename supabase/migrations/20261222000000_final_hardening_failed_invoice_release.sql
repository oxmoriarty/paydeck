-- Final hardening: verified failed invoice release.
--
-- An admin may put a held invoice back on sale only when the backend has independently established
-- that the payment transaction is conclusively failed on Solana (finalized getTransaction returned
-- meta.err). The route fetches that evidence itself; this function re-checks everything that lives in
-- the database under row locks and writes the audit trail:
--
--   * Admin only (assert_payment_admin), a reason of 10 to 2000 characters is required.
--   * The payment row, the invoice row and every other payment of the invoice are locked FOR UPDATE
--     in one transaction, so two admins, a settling payment and a new payment cannot interleave.
--   * The evidence must be conclusive and finalized, the signature must be the stored signature, and the
--     version token (payments.updated_at as read before the chain lookup) must still match. Otherwise
--     the evidence is stale and nothing changes.
--   * Never sets an invoice or payment to paid. Never moves expires_at. An invoice past its expiry
--     becomes expired, exactly like the existing release rules.
--   * Attempt history is kept: no payment, event, reconcile attempt or decision row is deleted or edited.
--   * Idempotent: a repeat call for an already released payment returns already_released and writes nothing.
--   * Every rejected attempt that reached the database is logged as a payment_events row
--     (admin_failed_invoice_release_rejected). A success appends a payment_review_decisions row
--     (action invoice_released) and a payment_events row (admin_failed_invoice_released).

alter table public.payment_review_decisions drop constraint if exists payment_review_decisions_action_check;
alter table public.payment_review_decisions
  add constraint payment_review_decisions_action_check
  check (action in ('verified_successful', 'verified_failed', 'unresolved', 'potentially_suspicious', 'invoice_released'));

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
  -- Hold every other payment of the invoice for the rest of the transaction.
  perform 1 from public.payments o where o.invoice_id = inv.id and o.id <> cur.id order by o.id for update;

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

revoke all on function public.admin_release_failed_invoice(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
