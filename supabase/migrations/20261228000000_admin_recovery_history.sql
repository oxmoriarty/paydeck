-- Admin read only history of merchant wallet recovery requests in every state. Existing decision
-- semantics, the pending queue and all write functions are unchanged. No email, proof or token data.
-- state: pending_review | awaiting_cooldown (approved, 48 hour wait) | rejected | completed | cancelled.
create or replace function public.admin_wallet_recovery_history(p_admin uuid, p_limit integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_payment_admin(p_admin);
  return (
    select coalesce(jsonb_agg(to_jsonb(x) order by x.requested_at desc, x.id), '[]'::jsonb) from (
      select r.id, r.user_id, pr.username, mp.business_name, r.old_address, r.new_address,
             r.requested_at, r.completes_at, r.status, r.merchant_review_state,
             case
               when r.status = 'completed' then 'completed'
               when r.status = 'cancelled' then 'cancelled'
               when r.status = 'rejected' or r.merchant_review_state = 'rejected' then 'rejected'
               when r.merchant_review_state = 'approved' then 'awaiting_cooldown'
               else 'pending_review'
             end as state,
             r.completed_at, r.cancelled_at,
             (select max(d.created_at) from public.wallet_recovery_decisions d where d.request_id = r.id) as reviewed_at
        from public.wallet_recovery_requests r
        join public.profiles pr on pr.id = r.user_id
        left join public.merchant_profiles mp on mp.user_id = r.user_id
       where r.merchant_review_state <> 'not_required'
       order by r.requested_at desc, r.id
       limit least(greatest(p_limit, 1), 100)
    ) x
  );
end;
$$;

revoke all on function public.admin_wallet_recovery_history(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_wallet_recovery_history(uuid, integer) to service_role;
