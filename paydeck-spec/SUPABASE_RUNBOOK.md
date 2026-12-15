# Hosted Supabase Runbook

Status: **written, not executed.** No hosted Supabase project, SMTP account or deployment exists in the build environment. Every step below is for the operator. Record results in HANDOFF.md under "Hosted Supabase" when run. Until then the hosted Supabase test type is `Blocked by missing credentials or infrastructure`.

Run `npm run config:check` first. It reports which variables are present and plausible, and never prints a value.

## 1. Create the project

1. Create a Supabase project (free tier). Note that free projects pause after inactivity (see DEPLOYMENT.md).
2. Copy from Project Settings, API: the project URL, the anon key and the service role key.
3. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` (local) and in Vercel (Production, mark the service role key sensitive). The service role key is server-only and must differ from the anon key.

## 2. Apply migrations in filename order

Apply every file in `supabase/migrations/`, oldest first, through the SQL editor or the Supabase CLI (`npx supabase@latest db push --remote`, see README Method 2 for the steps and the v2 and hand-applied caveats). Stop at the first error and do not continue.

| Order | File |
|---|---|
| 1 | `20261211000000_foundation.sql` |
| 2 | `20261212000000_payments_phase3.sql` |
| 3 | `20261213000000_phase4_invoices_requests.sql` |
| 4 | `20261214000000_phase5_refunds.sql` |
| 5 | `20261215000000_phase6_settlement_verification.sql` |
| 6 | `20261216000000_phase6_reconcile_retries.sql` |
| 7 | `20261217000000_phase6_invoice_drafts.sql` |
| 8 | `20261218000000_phase6_token_requests.sql` |
| 9 | `20261219000000_phase6_wallet_replacement.sql` |
| 10 | `20261220000000_phase6_admin_review.sql` |
| 11 | `20261221000000_phase6_review_followups.sql` |
| 12 | `20261222000000_final_hardening_failed_invoice_release.sql` |
| 13 | `20261223000000_final_hardening_wallet_recovery.sql` |
| 14 | `20261224000000_final_hardening_recipient_snapshot.sql` |
| 15 | `20261225000000_final_hardening_admin_rate_limit.sql` |
| 16 | `20261226000000_final_hardening_concurrency_fixes.sql` |
| 17 | `20261227000000_final_hardening_review_fixes.sql` |
| 18 | `20261228000000_admin_recovery_history.sql` |
| 19 | `20261229000000_remove_payment_requests.sql` |
| 20 | `20261230000000_preferred_currency.sql` (latest) |

**Migration 19 deletes data. Read this before applying it.** `20261229000000_remove_payment_requests.sql` permanently deletes every Payment Request: the whole `payment_requests` table is dropped, with its policies, indexes and triggers, and so are the request functions. It also deletes the payment attempts that were linked to a request and never reached the chain, with their `payment_events` rows. Exactly:

- **Deleted:** all rows of `payment_requests`; only payments with a request reference whose status is `initiated`, `awaiting_signature`, `failed` or `expired`, that have no transaction signature, no refund and no admin review decision, together with their events. The append-only guard on `payment_events` is lifted and restored inside one `DO` block, which is a single statement: if the delete fails, the block rolls back with the trigger change, so the guard is never left disabled.
- **Kept:** every other payment that had a request reference: `submitted`, `confirming`, `requires_review`, `confirmed`, anything with a transaction signature, refunded or admin reviewed. In-flight payments may still finalize on chain and stay available to reconcile, review and refund. It only loses the reference, because the column `payments.payment_request_id` is dropped. It stays as an ordinary payment with no invoice.
- **Not touched:** invoices, refunds, review decisions, profiles, wallets and every payment that was not linked to a request.

Back up first. For example `create table backup_payment_requests as select * from public.payment_requests;` and `create table backup_payments_request_link as select id, payment_request_id, payment_status from public.payments where payment_request_id is not null;`, or take a Supabase database backup or `pg_dump`. Keep the backup until the new flows are verified, then drop the backup tables.

**Orders open at deploy time.** Guest direct USDC orders created before this release hold an older quote shape: replaying one returns `409 order_outdated` (start again). Swap invoice orders created before this release have no `worstCaseUsdcBaseUnits`: execute refuses them with `409 order_insufficient` and marks them failed, nothing is sent, and the payer starts again for a fresh quote. This only affects orders still inside their short expiry window. To avoid it, deploy when few payers are mid checkout.

**Safety stop for duplicate confirmed payments.** The migration starts with a check, before it changes anything, that no invoice has more than one confirmed payment (the new unique index `payments_one_confirmed_per_invoice` cannot exist otherwise). If one does, it stops with SQLSTATE `23505` and this message:

`cannot enforce one confirmed payment per invoice: invoices with more than one confirmed payment: <references>. No changes were made. Review these payments, then re-apply.`

Nothing has been changed when this happens. Paydeck never deletes or rewrites payment records to resolve a duplicate. Find them with:

```sql
select i.reference, p.id, p.reference as payment_reference, p.transaction_signature, p.confirmed_at
  from public.payments p join public.invoices i on i.id = p.invoice_id
 where p.payment_status = 'confirmed'
   and i.id in (select invoice_id from public.payments where payment_status = 'confirmed' and invoice_id is not null group by invoice_id having count(*) > 1)
 order by i.reference, p.confirmed_at;
```

A person decides what happened (for example a double payment that needs a refund through the normal refund flow), then applies the file again. A stopped run left no change, so applying it again is correct in this case only.

**This file was edited in place.** The duplicate stop and the delete of unconfirmed request attempts were added to the same file, before it was applied anywhere (D-32). If your database already ran the earlier version, do NOT run the file again: it would fail or repeat work. The earlier version dropped the table and column and added the new objects, but did not delete request-linked unconfirmed payments (they remain as ordinary payments with no invoice) and had no duplicate stop (if duplicates existed, the unique index step failed). Verify what state you are in:

```sql
-- Already applied if this returns null (the table is gone):
select to_regclass('public.payment_requests');
-- Already applied if this returns 0 rows (the column is gone):
select column_name from information_schema.columns where table_schema = 'public' and table_name = 'payments' and column_name = 'payment_request_id';
-- Fully applied if this returns one row (the unique index exists):
select indexname from pg_indexes where schemaname = 'public' and indexname = 'payments_one_confirmed_per_invoice';
-- Invoice transition guard present (expect one row):
select tgname from pg_trigger where tgname = 'invoices_transition_guard' and not tgisinternal;
-- The append only guard must be enabled, 'O' means enabled (expect 'O'):
select tgenabled from pg_trigger where tgname = 'payment_events_append_only';
-- No invoice has two confirmed payments (expect 0 rows):
select invoice_id from public.payments where payment_status = 'confirmed' and invoice_id is not null group by invoice_id having count(*) > 1;
```

If the table is already gone, the request-linked payments that were not deleted can no longer be told apart from other payments. Use your backup table `backup_payments_request_link` (if you took one) to identify them. If the index is missing and the table is gone, the earlier run stopped at the index step: fix the duplicates with the query above, then create only that index by hand with the statement from the file, and do not re-run the whole file.

**Then apply migration 20 (`20261230000000_preferred_currency.sql`).** It adds `profiles.preferred_currency` (text, not null, default `USD`, check NGN, USD or EUR) and the service role only functions `get_preferred_currency` and `set_preferred_currency`. Every existing account gets USD. It is safe to run once, after migration 19. Check: `select column_name, column_default from information_schema.columns where table_name = 'profiles' and column_name = 'preferred_currency';` returns one row with default `'USD'::text`, and `select proname from pg_proc where proname in ('get_preferred_currency','set_preferred_currency');` returns two rows.

Order: `20261229000000_remove_payment_requests.sql` first, then `20261230000000_preferred_currency.sql`.

The list must match `ls supabase/migrations`. If a newer file exists, apply it too and update this table.

**Migration 21: `20261231000000_embedded_wallets.sql`** (embedded wallets release, additive). Apply it after `20261230000000_preferred_currency.sql`. It adds `profiles.recipient_gets_default`, `wallets.wallet_kind`, their service role only functions (`get_recipient_gets_default`, `set_recipient_gets_default`, `replace_wallet_with_kind`) and replaces the sales, activity and admin review json functions so Send as is amounts are not added into USDC totals. Check: `select column_name from information_schema.columns where column_name in ('recipient_gets_default','wallet_kind');` returns two rows. Tested on PGlite and local PostgreSQL only.

**Migration 22: `20261231010000_passkey_send_check.sql`** (Paydeck passkey check, additive). Apply it after migration 21. Apply order: `20261231000000_embedded_wallets.sql` then `20261231010000_passkey_send_check.sql`, both after `20261230000000_preferred_currency.sql`. Neither is applied in production yet. It adds the server only tables `passkey_credentials`, `passkey_challenges`, `passkey_settings` (RLS on, no client privileges) and the service role only functions `passkey_state`, `passkey_list_credentials`, `passkey_get_credential`, `passkey_issue_challenge`, `passkey_consume_challenge`, `passkey_add_credential`, `passkey_record_assertion`, `passkey_set_enabled`. Checks: `select to_regclass('public.passkey_credentials') is not null;` returns true. `select count(*) from pg_proc where proname like 'passkey_%';` returns 7. `select tablename, rowsecurity from pg_tables where tablename like 'passkey_%';` shows `rowsecurity = true` for three tables. Tested on PGlite and local PostgreSQL only.

**Migration 23: `20261231020000_passkey_reset.sql`** (passkey check email reset, additive). Apply it after migration 22. Full apply order: `20261231000000_embedded_wallets.sql`, `20261231010000_passkey_send_check.sql`, `20261231020000_passkey_reset.sql`. Not applied in production yet. It adds `passkey_reset_email_checks` and `passkey_reset_requests` (RLS on, no client privileges) and the service role only functions `passkey_reset_record_email_check`, `passkey_reset_request`, `passkey_reset_cancel`, `passkey_reset_complete`, `passkey_reset_due`, `passkey_reset_pending`, `passkey_reset_set_notification`. Checks: `select to_regclass('public.passkey_reset_requests') is not null;` returns true. `select count(*) from pg_proc where proname like 'passkey_reset_%';` returns 7. Until it is applied the reset is hidden in Settings. Tested on PGlite and local PostgreSQL only.

**Migration 24: `20261231030000_merchant_one_way.sql`** (one way Merchant upgrade, additive and idempotent). Apply it after migration 23. Full apply order: `20261231000000_embedded_wallets.sql`, `20261231010000_passkey_send_check.sql`, `20261231020000_passkey_reset.sql`, `20261231030000_merchant_one_way.sql`. It adds the trigger `profiles_account_type_one_way` on `public.profiles`, which raises "A merchant account cannot be changed back to a personal account" when `account_type` changes from merchant to anything else. Nothing else changes. Check: `select count(*) from pg_trigger where tgname = 'profiles_account_type_one_way';` returns 1. The app works before and after it is applied. Tested on PGlite and local PostgreSQL only.

**Migration 25: `20261231040000_activity_counterparty_tokens.sql`** (Activity counterparty address and paying token, additive and idempotent). Apply it after migration 24. Full apply order: `20261231000000_embedded_wallets.sql`, `20261231010000_passkey_send_check.sql`, `20261231020000_passkey_reset.sql`, `20261231030000_merchant_one_way.sql`, `20261231040000_activity_counterparty_tokens.sql`. It adds `payments.input_symbol`, `input_name` and `input_decimals` (nullable), the trigger `guard_payment_input_token` (fill once, then immutable), and replaces `create_payment` (stores the three columns) and `list_user_payments` (returns `counterparty_address`, `input_symbol`, `input_name`, `input_decimals` in addition to the old fields). Check: `select count(*) from information_schema.columns where table_name = 'payments' and column_name in ('input_symbol','input_name','input_decimals');` returns 3, and `select public.list_user_payments('00000000-0000-0000-0000-000000000000', 1);` returns `[]`. The app works before and after it is applied: without it the Activity rows show the username or "Guest wallet" and the paying token comes from the lookup alone. Tested on PGlite and local PostgreSQL only.

**Migration 26: `20261231050000_refund_invoice_only.sql`** (refunds for invoice payments only, additive and idempotent). Apply it after migration 25. Full apply order ends: `20261231030000_merchant_one_way.sql`, `20261231040000_activity_counterparty_tokens.sql`, `20261231050000_refund_invoice_only.sql`. It replaces `create_refund` with the same signature and grants, and raises `refund_not_allowed` when the payment has no invoice. Every other check is unchanged. The app works before and after it is applied: the server refuses a non-invoice refund first with 409 `refund_not_allowed`. Check: `select prosrc like '%refund_not_allowed%' from pg_proc where proname = 'create_refund';` returns true. Tested on PGlite and local PostgreSQL only.

Check after applying: `select proname from pg_proc where proname in ('settle_payment','claim_payment_reconcile','replace_wallet','publish_invoice','admin_reopen_for_verification');` returns five rows. Every table in `public` shows `rowsecurity = true` in `pg_tables`.

Identifiers were audited (unique, strictly ascending, CLI compatible, no correction needed); see DATABASE.md, Migration audit. New migrations must be hand named with a version above `20261230000000`, because `supabase migration new` would stamp an earlier real date and `db push` rejects that without `--include-all`.

Caveat: the migrations were run only on PGlite (embedded Postgres), never on hosted Supabase. A syntax or extension difference may appear. Report any error verbatim in HANDOFF.md.

## 3. RLS checks (hosted)

1. Create two test users. Sign in as each through the app.
2. Confirm each user sees only its own rows in `payments`, `invoices`, `refunds`.
3. As an authenticated client, an insert into `invoices` or `refunds` is denied, and `select public.create_refund(...)` fails.
4. `payment_reconcile_attempts` and `payment_review_decisions` are not readable by `anon` or `authenticated`.

## 4. Auth and email verification

1. Authentication, Providers: enable Email. Turn on "Confirm email".
2. Authentication, URL Configuration:
   - Site URL: `https://paydeckapp.vercel.app` (the exact production origin).
   - Redirect URLs allow-list: `https://paydeckapp.vercel.app/auth/confirm**` (sign up links, which carry `?next=`) and `https://paydeckapp.vercel.app/auth/callback**` (links already sent and any code flow). Add the `http://localhost:3000` equivalents only for local testing. Supabase matches `redirect_to` against this list, so a missing entry makes the email link fall back to the Site URL. Add these entries BEFORE deploying the app version that sends `emailRedirectTo=/auth/confirm?...`.
3. Email templates (Authentication, Emails, Templates). Paste these links so the email carries a token hash that `/auth/confirm` verifies on the server. Unlike the default `{{ .ConfirmationURL }}` link (PKCE code), this works when the email is opened on another device, for example reset on a PC and open on a phone.
   - "Reset Password" (recovery), link line:
     `<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password/update">Reset your password</a></p>`
   - "Confirm signup", link line:
     `<p><a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email">Confirm your email</a></p>`
     `{{ .RedirectTo }}` is `https://paydeckapp.vercel.app/auth/confirm?next=<destination>` as sent by the app, so the line yields `.../auth/confirm?next=...&token_hash=...&type=email`. If the redirect is not allow-listed Supabase substitutes the Site URL and this link breaks, so keep the allow-list entry above.
   - Do NOT change the "Magic Link" template. The wallet recovery email code flow calls `signInWithOtp` for an existing user, which sends the Magic Link template, and then `verifyOtp({ type: "email" })` with the typed code. That template must keep showing `{{ .Token }}`. The Reset Password and Confirm signup templates do not need `{{ .Token }}`.
   - Leave the other templates (Invite, Change Email, Reauthentication) unchanged.
4. App behaviour. Signup sends `emailRedirectTo = <origin>/auth/confirm?next=<destination>`. Reset keeps `redirectTo = <origin>/auth/callback?next=/reset-password/update`, which the new Reset Password template ignores (it is only used by the old default template). `src/app/auth/confirm/route.ts` checks `type` against `recovery, signup, email, email_change, invite, magiclink`, checks the token hash shape, calls `verifyOtp({ token_hash, type })`, sets the session cookies on the opening device, and redirects to `/reset-password/update` (recovery) or `/signup[?next=]` (everything else, `next` validated by `src/lib/auth/return-to.ts`). Failure redirects to `/login?error=link`. If the link still carries a `code` (an email sent before the template change), the route exchanges it like `/auth/callback`, which works only in the browser that requested it (`/login?error=browser` otherwise).
5. Without the template change: reset and sign up links keep the old PKCE behaviour and work only on the requesting device. With the template change and not-yet-deployed app: reset links hit `/auth/confirm`, which does not exist yet. Deploy the app first, then change templates.
6. Test: sign up with a real mailbox, open the link (also on a second device), confirm you land on `/signup` signed in with a verified email. Reusing the link must fail and redirect to `/login?error=link`.

## 5. Password recovery

1. From `/login`, request a reset for the test account.
2. Open the emailed link, also on a different device than the one that requested it. It must land on `/reset-password/update` with a session.
3. Set a new password, sign out, sign in with the new password. The old password must fail.
4. The request response must not reveal whether the email exists.

## 6. Gmail SMTP with an app password

Supabase's built-in mailer is heavily limited. D-09 chose Gmail custom SMTP.

1. In the Google account, turn on 2-Step Verification. Create an app password (Google Account, Security, App passwords). The 16 character value is shown once.
2. In Supabase, Authentication, Emails, SMTP Settings: enable custom SMTP.
   - Host `smtp.gmail.com`, port `465` (or `587`), username the full Gmail address, password the app password (no spaces), sender email the same address, sender name `Paydeck`.
3. Handling rules for the app password:
   - It lives only in the Supabase dashboard. It is not an app environment variable and must not be placed in `.env.local`, `.env.example`, Vercel, the repository, logs, chat or screenshots.
   - If it is exposed, revoke it in the Google account immediately and create a new one.
   - Rotate it by creating a new app password, saving it in the Supabase SMTP settings, then revoking the old one.
4. Limits: a personal Gmail account allows a few hundred messages per day. Do not plan bulk email. Verification and reset only.
5. Test: send a signup email and a reset email to an outside mailbox. Check the spam folder and the sender name. Record the date and result.
6. The app cannot read SMTP settings, so `npm run config:check` cannot verify them. This step is manual evidence only.

## 7. Admin bootstrap (optional)

Insert the Supabase auth user id into `admin_users` using the SQL editor (service role). There is no UI. See D-13.

## 8. Record results

In HANDOFF.md, under "Hosted Supabase test results", record for each step above: date, operator, pass or fail, and any error text with secrets removed. Do not mark any hosted Supabase item as tested without that record.

## 9. Concurrency check before go live (optional, local)
Migration `20261226000000_final_hardening_concurrency_fixes.sql` follows `20261225000000`. It changes three functions (`admin_release_failed_invoice`, `replace_wallet`, `complete_wallet_recovery`) without changing their signatures or grants. Apply it with the other migrations in filename order.

Before relying on a new migration set, run `npm run pg:test` on a workstation or CI runner. It applies all migrations to a throwaway local PostgreSQL and runs the concurrency scenarios. It never connects to hosted Supabase and refuses any database that is not on localhost with `test` in its name. Do not point `PG_TEST_URL` at a hosted project. See TESTING.md.

## 10. Scheduler secrets
The GitHub Actions reconcile workflow needs the repository secrets `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET` (see DEPLOYMENT.md). They are not Supabase settings. Wallet recovery notices need working SMTP (Gmail SMTP in section 6 for Supabase Auth mail, and the `SMTP_*` variables for the security notifier). Without SMTP the recovery request is stored but delivery is reported as not configured.

**Migration 21 is provider neutral (checked 2027-01-11).** Embedded wallets were removed from the app (D-50). Migrations 21 to 23 stay as they are and are not reverted: migration 21 also holds the Send as is default, which the app uses, and `wallets.wallet_kind`, `replace_wallet_with_kind` and the passkey tables and functions are unused. Original note: it had not been applied when this was written. Its only Privy mention was a comment, edited in place to say Openfort. No forward migration was needed for the provider change. The Paydeck passkey check adds a separate forward migration above it (see below).
