-- Final hardening: recipient snapshot and removal of the unproven held invoice release.
--
-- 1. Recipient snapshot. An invoice or payment request records the settlement wallet address that was
--    current when it became payable (an invoice when it is created open or published, a request when it is
--    created). From then on that address is the only recipient for the document. A later wallet replacement
--    or recovery changes where NEW invoices, NEW requests and username payments resolve, but never where an
--    existing invoice or request pays. The recipient of a pending document cannot be changed by anyone,
--    including the service role.
--      * The value is always set by a trigger from public.wallets. A client supplied value is overwritten.
--      * Drafts carry no snapshot. It is taken at publish, from the wallet at that moment.
--      * A payment attached to an invoice or request must use the snapshot as its recipient wallet, so
--        payment orders, and therefore verification and settlement (which compare chain data with
--        payments.recipient_wallet_address), always check the original recipient.
--      * Existing rows are backfilled from the current wallet of their owner (the best information there is).
--
-- 2. admin_release_held_invoice released an invoice without any chain proof. It is dropped. The only
--    release path is admin_release_failed_invoice, which requires conclusive finalized failure evidence.

alter table public.invoices add column recipient_wallet_address text;
alter table public.payment_requests add column recipient_wallet_address text;

-- Backfill before the guard exists.
update public.invoices i
   set recipient_wallet_address = w.address
  from public.wallets w
 where w.user_id = i.merchant_user_id and i.status <> 'draft';
update public.payment_requests r
   set recipient_wallet_address = w.address
  from public.wallets w
 where w.user_id = r.requester_user_id;

create or replace function public.snapshot_invoice_recipient()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.recipient_wallet_address := case when new.status = 'draft' then null
      else (select w.address from public.wallets w where w.user_id = new.merchant_user_id) end;
  elsif old.status = 'draft' then
    -- Publish takes the snapshot. A draft never holds one.
    new.recipient_wallet_address := case when new.status = 'open'
      then (select w.address from public.wallets w where w.user_id = new.merchant_user_id) else null end;
  elsif new.recipient_wallet_address is distinct from old.recipient_wallet_address then
    raise exception 'the recipient of an invoice cannot change' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger invoices_recipient_snapshot before insert or update on public.invoices
  for each row execute function public.snapshot_invoice_recipient();

create or replace function public.snapshot_request_recipient()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.recipient_wallet_address := (select w.address from public.wallets w where w.user_id = new.requester_user_id);
  elsif new.recipient_wallet_address is distinct from old.recipient_wallet_address then
    raise exception 'the recipient of a payment request cannot change' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger payment_requests_recipient_snapshot before insert or update on public.payment_requests
  for each row execute function public.snapshot_request_recipient();

-- A payment for an invoice or request pays the snapshot recipient. Nothing else is accepted.
create or replace function public.enforce_payment_recipient_snapshot()
returns trigger
language plpgsql
as $$
declare
  v_snapshot text;
begin
  if new.invoice_id is not null then
    select i.recipient_wallet_address into v_snapshot from public.invoices i where i.id = new.invoice_id;
  elsif new.payment_request_id is not null then
    select r.recipient_wallet_address into v_snapshot from public.payment_requests r where r.id = new.payment_request_id;
  else
    return new;
  end if;
  if v_snapshot is null or new.recipient_wallet_address is distinct from v_snapshot then
    raise exception 'payment recipient must match the recipient recorded on the invoice or request' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger payments_recipient_snapshot before insert on public.payments
  for each row execute function public.enforce_payment_recipient_snapshot();

-- Projections read the snapshot. Only a draft (no snapshot yet) shows the live wallet, so publish can tell
-- whether the merchant has one.
create or replace function public.invoice_json(i public.invoices)
returns jsonb
language sql
stable
as $$
  select to_jsonb(i) || jsonb_build_object(
    'amount_minor', i.amount_minor::text,
    'settlement_target_usdc_base_units', i.settlement_target_usdc_base_units::text,
    'minimum_settlement_usdc_base_units', i.minimum_settlement_usdc_base_units::text,
    'merchant_username', (select p.username from public.profiles p where p.id = i.merchant_user_id),
    'business_name', (select m.business_name from public.merchant_profiles m where m.user_id = i.merchant_user_id),
    'merchant_wallet', case when i.status = 'draft'
      then (select w.address from public.wallets w where w.user_id = i.merchant_user_id)
      else i.recipient_wallet_address end
  )
$$;

create or replace function public.request_json(r public.payment_requests)
returns jsonb
language sql
stable
as $$
  select to_jsonb(r) || jsonb_build_object(
    'amount_value', r.amount_value::text,
    'token_amount_base_units', r.token_amount_base_units::text,
    'requester_username', (select p.username from public.profiles p where p.id = r.requester_user_id),
    'requester_display_name', (select p.display_name from public.profiles p where p.id = r.requester_user_id),
    'requester_wallet', r.recipient_wallet_address
  )
$$;

revoke all on function public.invoice_json(public.invoices) from public, anon, authenticated;
revoke all on function public.request_json(public.payment_requests) from public, anon, authenticated;

-- Gap: release without chain proof. Replaced by admin_release_failed_invoice.
drop function if exists public.admin_release_held_invoice(uuid, text, text);
