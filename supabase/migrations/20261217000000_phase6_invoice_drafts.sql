-- Phase 6: Draft invoices.
--
-- Lifecycle (codes): draft -> open (Awaiting Payment, via publish_invoice) -> processing -> paid | underpaid.
--   open -> expired (lazy) ; draft | open -> cancelled.
-- Drafts are private to the merchant. They are never payable (create_payment and create_payment
-- execution already require status = 'open') and are never shown to guests (public routes return
-- not found for drafts). Drafts do not expire: lazy expiry only touches status = 'open'. The draft
-- keeps the merchant's chosen expiry length in expiry_seconds, and expires_at is recomputed from
-- the publish time. Settlement target and minimum are recomputed at publish from fresh rates.
-- Existing rows are unchanged: the new column is nullable and no status is rewritten.

alter table public.invoices
  add column expiry_seconds integer check (expiry_seconds is null or expiry_seconds > 0);

-- A draft can only exist from creation. No other state may move back to draft.
create or replace function public.guard_invoice_draft()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'draft' and old.status is distinct from 'draft' then
    raise exception 'invoices cannot return to draft' using errcode = '23514';
  end if;
  if old.status = 'draft' and new.status not in ('draft', 'open', 'cancelled') then
    raise exception 'a draft can only be published or cancelled' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger invoices_draft_guard before update on public.invoices
  for each row execute function public.guard_invoice_draft();

-- p->>'status' is 'draft' or absent/'open'. Anything else is rejected.
create or replace function public.create_invoice(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  created public.invoices;
  v_status text := coalesce(nullif(p->>'status', ''), 'open');
begin
  if v_status not in ('open', 'draft') then
    raise exception 'invoices start as draft or open' using errcode = '23514';
  end if;
  insert into public.invoices (
    reference, merchant_user_id, description, amount_minor, currency_code,
    settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, settlement_tolerance_bps,
    status, expires_at, expiry_seconds
  ) values (
    p->>'reference', (p->>'merchant_user_id')::uuid, p->>'description', (p->>'amount_minor')::bigint,
    p->>'currency_code', (p->>'settlement_target_usdc_base_units')::numeric,
    (p->>'minimum_settlement_usdc_base_units')::numeric,
    nullif(p->>'settlement_tolerance_bps', '')::integer, v_status, (p->>'expires_at')::timestamptz,
    nullif(p->>'expiry_seconds', '')::integer
  ) returning * into created;
  return public.invoice_json(created);
end;
$$;

-- outcome: published | not_draft | missing_wallet | invalid | not_found
-- p carries the server computed settlement values and the new expiry. Required fields are validated here.
create or replace function public.publish_invoice(p_reference text, p_merchant uuid, p jsonb)
returns jsonb
language plpgsql
as $$
declare
  inv public.invoices;
begin
  select * into inv from public.invoices where reference = p_reference for update;
  if not found or inv.merchant_user_id <> p_merchant then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if inv.status <> 'draft' then
    return jsonb_build_object('outcome', 'not_draft', 'invoice', public.invoice_json(inv));
  end if;
  if char_length(btrim(inv.description)) = 0 or inv.amount_minor <= 0
     or (p->>'settlement_target_usdc_base_units') is null
     or (p->>'minimum_settlement_usdc_base_units') is null
     or (p->>'expires_at') is null
     or (p->>'expires_at')::timestamptz <= now() then
    return jsonb_build_object('outcome', 'invalid', 'invoice', public.invoice_json(inv));
  end if;
  if not exists (select 1 from public.wallets w where w.user_id = inv.merchant_user_id) then
    return jsonb_build_object('outcome', 'missing_wallet', 'invoice', public.invoice_json(inv));
  end if;
  update public.invoices
     set status = 'open',
         settlement_target_usdc_base_units = (p->>'settlement_target_usdc_base_units')::numeric,
         minimum_settlement_usdc_base_units = (p->>'minimum_settlement_usdc_base_units')::numeric,
         settlement_tolerance_bps = nullif(p->>'settlement_tolerance_bps', '')::integer,
         expires_at = (p->>'expires_at')::timestamptz
   where id = inv.id returning * into inv;
  return jsonb_build_object('outcome', 'published', 'invoice', public.invoice_json(inv));
end;
$$;

-- Drafts are counted separately from Awaiting Payment.
create or replace function public.merchant_sales(p_merchant uuid, p_limit integer default 50)
returns jsonb
language plpgsql
as $$
declare
  summary jsonb;
  items jsonb;
begin
  update public.invoices set status = 'expired'
   where merchant_user_id = p_merchant and status = 'open' and expires_at <= now();

  select jsonb_build_object(
    'received_usdc_base_units', coalesce(sum(p.output_usdc_value) filter (where p.payment_status = 'confirmed'), 0)::text,
    'confirmed_payments', count(*) filter (where p.payment_status = 'confirmed'),
    'needs_review', count(*) filter (where p.payment_status = 'requires_review'),
    'paid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'paid'),
    'underpaid_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'underpaid'),
    'open_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status in ('open', 'processing')),
    'draft_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'draft'),
    'expired_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'expired'),
    'cancelled_invoices', (select count(*) from public.invoices i where i.merchant_user_id = p_merchant and i.status = 'cancelled')
  ) into summary
  from public.payments p where p.recipient_user_id = p_merchant;

  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) into items from (
    select i.reference,
           i.description,
           i.amount_minor::text as amount_minor,
           i.currency_code,
           i.status,
           i.expires_at,
           i.created_at,
           i.settlement_target_usdc_base_units::text as settlement_target_usdc_base_units,
           p.reference as payment_reference,
           p.output_usdc_value::text as received_usdc_base_units,
           case when p.output_usdc_value is not null
             then greatest(p.output_usdc_value - i.settlement_target_usdc_base_units, 0)::text else null end as excess_usdc_base_units
      from public.invoices i
      left join public.payments p on p.id = i.consumed_by_payment_id
     where i.merchant_user_id = p_merchant
     order by i.created_at desc
     limit p_limit
  ) r;

  return jsonb_build_object('summary', summary, 'invoices', items);
end;
$$;

revoke all on function public.create_invoice(jsonb) from public, anon, authenticated;
revoke all on function public.publish_invoice(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.merchant_sales(uuid, integer) from public, anon, authenticated;
