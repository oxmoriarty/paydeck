-- Phase 6 review follow-ups.
--
-- 1. An admin "Verified failed" decision no longer releases the invoice. The payment may hold real
--    funds (for example input_exceeds_authorized), so the invoice stays `processing` and cannot be paid
--    again until an admin takes a second, explicit step (admin_release_held_invoice).
-- 2. admin_fail_and_record fails the payment and appends the audit row in one transaction.
-- 3. admin_unrecorded_reverifications lists re-verifications that left no newer decision row
--    (a crash between the separate steps), so an operator can reconcile them.
-- 4. The invoice tolerance column is limited to 0..100 bps (validated for new rows only).

alter table public.invoices drop constraint if exists invoices_settlement_tolerance_bps_check;
alter table public.invoices
  add constraint invoices_settlement_tolerance_bps_check
  check (settlement_tolerance_bps is null or settlement_tolerance_bps between 0 and 100) not valid;

create or replace function public.sync_after_payment_update()
returns trigger
language plpgsql
as $$
begin
  if new.payment_status is not distinct from old.payment_status then
    return new;
  end if;

  if new.invoice_id is not null then
    if new.payment_status = 'submitted' then
      update public.invoices set status = 'processing' where id = new.invoice_id and status = 'open';
    elsif new.payment_status in ('failed', 'expired') and new.failure_code is distinct from 'admin_verified_failed' then
      -- Release the invoice only if nothing else is in flight for it. A payment an admin closed as
      -- failed (admin_verified_failed) keeps the invoice held: funds may have arrived.
      update public.invoices i
         set status = case when i.expires_at <= now() then 'expired' else 'open' end
       where i.id = new.invoice_id
         and i.status = 'processing'
         and not exists (
           select 1 from public.payments p
            where p.invoice_id = i.id and p.id <> new.id
              and p.payment_status in ('submitted', 'confirming', 'requires_review')
         );
    end if;
  end if;

  if new.payment_request_id is not null and new.payment_status = 'confirmed' then
    update public.payment_requests
       set status = case
             when new.required_minimum_usdc_base_units is not null
              and new.output_usdc_value >= new.required_minimum_usdc_base_units then 'paid'
             else 'underpaid' end
     where id = new.payment_request_id and status = 'pending';
  end if;
  return new;
end;
$$;

-- Verified failed, after verification still could not confirm the payment. The payment becomes failed.
-- The trigger keeps a processing invoice held (see sync_after_payment_update): release is a separate admin step.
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

-- State change and audit row in one transaction. If the audit row is rejected, the failure is rolled back.
create or replace function public.admin_fail_and_record(
  p_admin uuid,
  p_reference text,
  p_review_reason text,
  p_explanation text,
  p_evidence_refs jsonb,
  p_detail jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
as $$
declare
  rec jsonb;
begin
  perform public.assert_payment_admin(p_admin);
  perform public.admin_fail_reviewed_payment(p_admin, p_reference);
  rec := public.admin_record_review_decision(
    p_admin, p_reference, 'verified_failed', 'requires_review', 'failed', p_review_reason, p_explanation, p_evidence_refs, p_detail);
  if coalesce((rec->>'recorded')::boolean, false) is not true then
    raise exception 'decision not recorded: %', coalesce(rec->>'reason', 'unknown') using errcode = '23514';
  end if;
  return rec;
end;
$$;

-- Second explicit admin step: put the invoice of an admin-failed payment back on sale after the admin
-- has confirmed that no funds arrived. Only for a payment closed as admin_verified_failed.
-- outcome: released | not_held | not_found
create or replace function public.admin_release_held_invoice(p_admin uuid, p_reference text, p_explanation text)
returns jsonb
language plpgsql
as $$
declare
  cur public.payments;
  inv public.invoices;
begin
  perform public.assert_payment_admin(p_admin);
  if p_explanation is null or char_length(p_explanation) < 10 then
    raise exception 'explanation required' using errcode = '23514';
  end if;
  select * into cur from public.payments where reference = p_reference for update;
  if not found or cur.invoice_id is null then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  select * into inv from public.invoices where id = cur.invoice_id for update;
  if cur.payment_status <> 'failed' or cur.failure_code <> 'admin_verified_failed' or inv.status <> 'processing'
     or exists (
       select 1 from public.payments p
        where p.invoice_id = inv.id and p.id <> cur.id
          and p.payment_status in ('submitted', 'confirming', 'requires_review')
     ) then
    return jsonb_build_object('outcome', 'not_held');
  end if;
  update public.invoices
     set status = case when expires_at <= now() then 'expired' else 'open' end
   where id = inv.id
   returning * into inv;
  insert into public.payment_events (payment_id, event_type, from_status, to_status, metadata)
  values (cur.id, 'admin_invoice_released', 'failed', 'failed',
          jsonb_build_object('admin_user_id', p_admin, 'explanation', left(p_explanation, 2000), 'invoice_status', inv.status));
  return jsonb_build_object('outcome', 'released', 'invoice_status', inv.status);
end;
$$;

-- Re-verifications with no decision row after them (a crash between the separate steps).
create or replace function public.admin_unrecorded_reverifications(p_admin uuid)
returns jsonb
language plpgsql
stable
as $$
begin
  perform public.assert_payment_admin(p_admin);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'reference', p.reference, 'status', p.payment_status, 'reverified_at', e.last_at) order by e.last_at), '[]'::jsonb)
      from public.payments p
      join lateral (
        select max(x.created_at) as last_at from public.payment_events x
         where x.payment_id = p.id and x.event_type = 'admin_reverify'
      ) e on e.last_at is not null
     where not exists (
       select 1 from public.payment_review_decisions d where d.payment_id = p.id and d.created_at >= e.last_at
     )
  );
end;
$$;

revoke all on function public.admin_fail_and_record(uuid, text, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.admin_release_held_invoice(uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_unrecorded_reverifications(uuid) from public, anon, authenticated;
