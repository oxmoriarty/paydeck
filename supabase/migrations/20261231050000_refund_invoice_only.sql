-- create_refund: refunds exist only for invoice payments. A payment with no invoice (Normal Pay) is never refundable.
-- The application enforces the same rule first (409 refund_not_allowed). This repeats it in the function as defense in depth.
-- Same signature, so grants are kept. Additive and idempotent. Every other check is unchanged from 20261231000000.
create or replace function public.create_refund(
  p_original_reference text,
  p_merchant uuid,
  p_amount numeric,
  p_reference text,
  p_blockhash text,
  p_last_valid numeric,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
as $$
declare
  pay public.payments;
  created public.refunds;
  refundable numeric;
begin
  select * into pay from public.payments where reference = p_original_reference for update;
  if not found or pay.recipient_user_id is distinct from p_merchant then
    return jsonb_build_object('rejected', 'not_found');
  end if;
  if pay.invoice_id is null then
    raise exception 'refund_not_allowed: only invoice payments can be refunded';
  end if;
  if pay.payment_status <> 'confirmed' or pay.verification_status <> 'verified'
     or pay.output_usdc_value is null or pay.output_usdc_value <= 0
     or pay.jupiter_router = 'direct_token' then
    return jsonb_build_object('rejected', 'not_refundable');
  end if;
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('rejected', 'invalid_amount');
  end if;

  -- Release unsigned refunds whose signing window has passed.
  update public.refunds
     set status = 'failed', failure_code = 'order_expired'
   where original_payment_id = pay.id and status = 'pending' and order_expires_at <= now();

  refundable := pay.output_usdc_value - public.refund_reserved(pay.id);
  if p_amount > refundable then
    return jsonb_build_object('rejected', 'exceeds_refundable', 'refundable', greatest(refundable, 0)::text);
  end if;

  insert into public.refunds (
    reference, original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units,
    status, recent_blockhash, last_valid_block_height, order_expires_at
  ) values (
    p_reference, pay.id, p_merchant, pay.payer_wallet_address, p_amount,
    'pending', p_blockhash, p_last_valid, p_expires_at
  ) returning * into created;

  return jsonb_build_object(
    'refund', public.refund_json(created),
    'signer_wallet_address', pay.recipient_wallet_address,
    'refundable_after', (refundable - p_amount)::text
  );
end;
$$;
