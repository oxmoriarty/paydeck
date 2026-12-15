# Database Schema and RLS Specification

## General rules

- Use UUID primary keys unless a field needs a deterministic external identifier.
- Store money and token quantities as integer base units or exact decimal/numeric values. Never use binary floating-point for settlement arithmetic.
- Store timestamps as `timestamptz` in UTC.
- Enforce uniqueness and state invariants in the database where possible.
- Every user-owned table must have RLS enabled.
- Service-role credentials must remain server-side. Never expose the Supabase service role key to clients.
- Use migrations committed to version control. Do not make undocumented dashboard-only schema changes.

## Core tables

### `profiles`
- `id uuid primary key references auth.users(id) on delete cascade`
- `username text not null unique`
- `account_type text not null check in ('personal','merchant')`
- `display_name text`
- `avatar_url text null`
- `created_at`, `updated_at`
- `username_normalized text not null unique` (lowercase canonical form)

### `wallets`
- `id uuid primary key`
- `user_id uuid not null unique references profiles(id)`
- `address text not null unique`
- `chain text not null default 'solana-mainnet'`
- `verified_at timestamptz not null`
- `wallet_standard_name text null`
- `created_at`, `updated_at`

One wallet per account. The wallet is both the user's connected wallet and USDC settlement destination.

Wallet replacement (migration `20261219000000`): clients have `select` only on `wallets` (no insert, update or delete grant, and no update grant on profile identity columns). `replace_wallet(p_user_id, p_old_challenge_id, p_old_nonce_hash, p_new_challenge_id, p_new_nonce_hash, p_new_address, p_wallet_name, p_ip_hash, p_now)` (two signature version from migration `20261223000000`; the first version took one challenge) is SECURITY DEFINER, executable by `service_role` only, and returns `{status}` of `replaced`, `no_wallet`, `same_wallet`, `wallet_unavailable` or `challenge_invalid`. Trigger `wallets_guard` raises on any change of `address` or `user_id` unless the transaction local setting `paydeck.wallet_replace` is `on`, which only `replace_wallet` sets. `payments.recipient_wallet_address`, `refunds.recipient_wallet_address` and similar columns are snapshots and are never updated by it. Audit event type `wallet_replaced` stores the old and new public addresses.

Wallet recovery (migration `20261223000000`). `wallet_challenges.purpose` also allows `wallet-replace-old`, `wallet-replace-new` and `wallet-recovery`. New server only tables (RLS on, no client grants): `wallet_recovery_email_checks` (15 minute single use email proof), `wallet_recovery_requests` (status `pending|cancelled|completed|rejected`, `old_address`, `new_address`, `requested_at`, `completes_at` fixed to `requested_at + 48 hours` by a check, `email_verified_at`, public `proof_message` and `proof_signature`, `merchant_review_state` `not_required|pending|approved|rejected`, notification statuses; partial unique index `wallet_recovery_one_pending` allows one pending request per user) and `wallet_recovery_decisions` (append only admin decisions with explanation and 1 to 10 evidence references). Service role only functions, all with an optional `p_now` for tests: `record_recovery_email_check`, `request_wallet_recovery`, `cancel_wallet_recovery`, `review_wallet_recovery` (needs `admin_users`), `admin_wallet_recovery_queue`, `admin_wallet_recovery_history` (migration `20261228000000`, read only, admin checked, no proof or email data), `complete_wallet_recovery` (re-checks cooldown, merchant review, unchanged old wallet and free new address, swaps the wallet, deletes `auth.sessions` of the user when that table exists, audits), `due_wallet_recoveries`, `get_wallet_recovery_request`, `latest_wallet_recovery`, `set_wallet_recovery_notification`.

### `merchant_profiles`
- `user_id uuid primary key references profiles(id)`
- `business_name text not null`
- `business_description text null`
- `support_email text null`
- `logo_url text null`
- `created_at`, `updated_at`

Only merchant accounts may access merchant profile records. Keep collected data minimal.

### `invoices`
- `id uuid primary key`
- `reference text not null unique`
- `merchant_user_id uuid not null references profiles(id)`
- `description text not null`
- `amount_minor bigint not null`
- `currency_code text not null check in ('NGN','USD','EUR')`
- `settlement_target_usdc_base_units numeric(38,0) not null`
- `minimum_settlement_usdc_base_units numeric(38,0) not null`
- `status text not null`
- `expires_at timestamptz not null`
- `consumed_by_payment_id uuid null`
- `expiry_seconds integer null check (> 0)` (Phase 6, migration `20261217000000`)
- `created_at`, `updated_at`

Draft invoices (Phase 6): `status = 'draft'` is private to the merchant. It is created only through `create_invoice` with `status: 'draft'` (any other start besides `open` is rejected) and can only move to `open` through `publish_invoice` or to `cancelled`. A trigger (`invoices_draft_guard`) blocks any move back to draft and any other exit from draft. Drafts never expire: lazy expiry in `get_invoice` and `merchant_sales` only touches `status = 'open'`, so a draft's `expires_at` is a placeholder. `expiry_seconds` keeps the merchant's chosen window; `publish_invoice` sets `expires_at = now + expiry_seconds`, recomputes the settlement target and minimum from fresh rates (passed by the server) and validates description, amount, expiry and a linked wallet. Existing rows are untouched (the new column is nullable, no status is rewritten). `create_payment` already requires `status = 'open'`, so a draft cannot be paid. Clients have no insert grant and read only their own invoices under RLS. `merchant_sales` adds `draft_invoices`.

`amount_minor` must use the appropriate currency exponent and be interpreted through a currency utility. Settlement values are stored in USDC base units with exact arithmetic. The minimum comes from `INVOICE_SETTLEMENT_TOLERANCE_BPS` (approved default 50, D-06) at creation, and the tolerance used is stored in `settlement_tolerance_bps`.

Phase 6 additions (migration `20261215000000`): `invoices.settlement_tolerance_bps integer null (0..10000 in this migration, tightened to 0..100 by `20261221000000`)`; `payments.required_target_usdc_base_units` and `required_minimum_usdc_base_units numeric(38,0) null` (server derived at order time for invoice payments, never from the client); `payments.settlement_evidence jsonb null` (expected, actual, tolerance, minimum, result, verification evidence). `settle_payment` applies the invoice minimum to the measured on-chain USDC.

### `payments`
- `id uuid primary key`
- `reference text not null unique`
- `payer_user_id uuid null references profiles(id)` (null for guest)
- `payer_wallet_address text not null`
- `recipient_user_id uuid null references profiles(id)`
- `recipient_wallet_address text not null`
- `invoice_id uuid null references invoices(id)`
- `input_mint text not null`
- `input_token_program text not null`
- `input_amount_base_units numeric(38,0) null`
- `output_mint text not null`
- `output_token_program text not null`
- `output_amount_base_units numeric(38,0) null`
- `output_usdc_value numeric(38,0) null`
- `fiat_currency text null`
- `fiat_amount_minor bigint null`
- `jupiter_request_id text null`
- `transaction_signature text null unique`
- `payment_status text not null`
- `verification_status text not null`
- `submitted_at`, `confirmed_at`, `finalized_at`
- `failure_code text null`
- `failure_detail_safe text null`
- `created_at`, `updated_at`

Do not store secrets or full signed transaction payloads longer than necessary. If a temporary payload must be retained for recovery, define strict retention and access controls.

### Reconciliation state (Phase 6, migration `20261216000000`)
`payments` gains `reconcile_attempts`, `last_attempt_at`, `next_retry_at`, `last_error` (a code, never provider text), `reconcile_lease_until` and `reconcile_state` (`pending`, `resolved`, `review`). `payment_reconcile_attempts` is append only (update and delete rejected), unique per `(payment_id, attempt_no)`, with `trigger_source` (`immediate`, `scheduled`, `opportunistic`, `manual`), `outcome`, `retryable`, `next_retry_at` and `detail`. RLS is enabled with no grants or policies for clients, so only the service role reads it. SQL functions, all revoked from clients: `claim_payment_reconcile` (row lock, eligibility, due and lease checks, increments the attempt count), `finish_payment_reconcile`, `list_due_payment_reconciliations` (bounded to 100), `list_expired_unsigned_payments`. Backoff values are computed in TypeScript and passed in as seconds.

### Admin Review (Phase 6, migration `20261220000000`)
`admin_users(user_id, note, created_at, disabled_at)`: the only source of admin authority, separate from `profiles.account_type`. Rows are created by an operator with the service role. RLS enabled, no grants for clients. `payment_review_decisions(id, payment_id, payment_reference, admin_user_id, action, previous_status, resulting_status, review_reason, explanation, evidence_refs, detail, created_at)`: append only (update, delete and truncate rejected by triggers), RLS enabled, no client grants. `action` is `verified_successful`, `verified_failed`, `unresolved` or `potentially_suspicious`. The explanation is 10 to 2000 characters and `evidence_refs` is a JSON array of 1 to 10 items. SQL functions (service role only, each checks the admin id): `is_payment_admin`, `admin_review_queue`, `admin_review_detail`, `admin_reopen_for_verification` (requires_review to confirming, resets the reconcile schedule), `admin_restore_review`, `admin_fail_reviewed_payment`, `admin_record_review_decision` (the resulting state must equal the payment's real state, and `confirmed` needs a verified, finalized payment).

### `payment_events`
- `id uuid primary key`
- `payment_id uuid not null references payments(id)`
- `event_type text not null`
- `from_status text null`
- `to_status text null`
- `metadata jsonb not null default '{}'`
- `created_at`

Append-only audit history. Restrict metadata to non-secret values.

### `refunds`
- `id uuid primary key`
- `original_payment_id uuid not null references payments(id)`
- `merchant_user_id uuid not null references profiles(id)`
- `recipient_wallet_address text not null`
- `amount_usdc_base_units numeric(38,0) not null`
- `transaction_signature text unique null`
- `status text not null`
- `created_at`, `updated_at`

Refunds are independent new transactions. Support full or partial amounts within verified received USDC balance. The merchant signs the outgoing transaction.

### `wallet_challenges`
- `id uuid primary key`
- `wallet_address text not null`
- `nonce_hash text not null unique`
- `domain text not null`
- `purpose text not null`
- `expires_at timestamptz not null`
- `consumed_at timestamptz null`
- `created_at`

Store only a nonce hash where practical. Challenges are single-use and short-lived.

### `token_eligibility_snapshots`
- `id uuid primary key`
- `mint_address text not null`
- `coingecko_asset_id text null`
- `price_usd numeric(38,18) not null`
- `liquidity_usd numeric(38,18) not null`
- `volume_24h_usd numeric(38,18) not null`
- `market_data_at timestamptz not null`
- `eligibility_status text not null`
- `rejection_reasons jsonb not null default '[]'`
- `created_at`

Cache/snapshot only what is needed for traceability. Do not treat a snapshot as permanent eligibility.

### `idempotency_records`
- `id uuid primary key`
- `scope text not null`
- `idempotency_key text not null`
- `request_hash text not null`
- `response_reference text null`
- `created_at`
- unique (`scope`, `idempotency_key`)

## RLS policy intent

Implement and test policies; these are behavioral requirements, not copy-paste SQL.

- Profiles: authenticated users can read public profile fields needed for username resolution/payment display; users can update only their own permitted fields. Never expose auth email.
- Wallets: owner can read their own wallet. Public recipient resolution should return only the verified wallet needed for a specific authorized payment operation through a server-side function, not unrestricted table reads.
- Merchant profiles: public checkout may read approved public business display fields; owner can manage their own profile.
- Invoices: merchant owner can create/read/update their own invoices. Public invoice checkout reads only a safe projection for a valid invoice reference. Guests cannot query arbitrary invoice rows.
- Payments: payer and recipient may see appropriately scoped payment details. Guest payment lookup is via unguessable reference and safe projection. Do not expose other users' history.
- Refunds: merchant owner can view/create refund requests for their own original payments. Recipient can see relevant refund status.
- Wallet challenges: never directly accessible to ordinary clients.
- Eligibility snapshots: read through server-side API; do not expose provider secrets.
- Payment events: scoped to participants; sensitive internal verification metadata remains server-only.
- Idempotency records: server-only.

## Database invariants

- A username is unique after normalization.
- A wallet address belongs to at most one profile.
- A payment signature can be associated with at most one payment.
- An invoice can be consumed by at most one successful on-chain payment.
- A successful Underpaid payment consumes the invoice just like Paid.
- A refund signature is unique.
- Payment state changes must be validated against an explicit transition map.
- A client cannot change recipient wallet, output mint, invoice ownership, settlement state, or verification result.

## Migration and test requirements

- Enable RLS on every user-data table.
- Include positive and negative policy tests for each role: owner, unrelated authenticated user, guest, and service role.
- Add unique indexes and check constraints.
- Use database transactions for invoice consumption and settlement updates.
- Test concurrent attempts to pay the same invoice.

## Hosted Supabase status (Phase 6, FEAT-009)

There are twenty migrations, `20261211000000_foundation.sql` through `20261230000000_preferred_currency.sql`. All have been applied only on PGlite and a local throwaway PostgreSQL. None has run on a hosted Supabase project. The ordered list, post-migration checks and RLS checks are in SUPABASE_RUNBOOK.md. A new migration must sort after `20261230000000`. See the migration audit below (written when there were eighteen).

Review follow-up migration `20261221000000_phase6_review_followups.sql`: `invoices.settlement_tolerance_bps` check tightened to 0..100 (`not valid`, so existing rows are not rechecked, new rows are). `sync_after_payment_update` no longer releases a `processing` invoice when the payment failed with `failure_code = admin_verified_failed`. New service role only functions: `admin_fail_and_record` (fail the payment and append the audit row in one transaction, rolled back together if the audit row is rejected), `admin_release_held_invoice(admin, reference, explanation)` (dropped in `20261224000000`; second explicit step: puts the invoice of an admin-failed payment back to `open` or `expired`, logs `admin_invoice_released`), `admin_unrecorded_reverifications(admin)` (lists payments with an `admin_reverify` event and no later decision row). The `admin_fail_reviewed_payment` comment no longer claims it never touches invoices.

Final hardening migration `20261222000000_final_hardening_failed_invoice_release.sql`: `payment_review_decisions.action` also allows `invoice_released`. New service role only function `admin_release_failed_invoice(admin, reference, signature, expected_version, reason, evidence)` returns `released`, `already_released`, `rejected` (with a reason) or `not_found`. It locks the payment, the invoice and the invoice's other payments, requires conclusive finalized failure evidence for the stored signature and an unchanged `payments.updated_at`, never writes paid and never moves `expires_at`. A `requires_review` payment becomes `failed` (`onchain_failure`); an admin closed payment keeps `admin_verified_failed`. Events: `admin_failed_invoice_released`, `admin_failed_invoice_release_rejected`.

Recipient snapshot (migration `20261224000000_final_hardening_recipient_snapshot.sql`): `invoices.recipient_wallet_address` (text, null for drafts and for owners without a wallet). Trigger `invoices_recipient_snapshot` sets it from `wallets` on insert (any client value is overwritten), on publish for drafts, and reject every later change. `payments_recipient_snapshot` (before insert on `payments`) requires `recipient_wallet_address` of an invoice payment to equal the snapshot. `invoice_json.merchant_wallet` returns the snapshot (a draft returns the live wallet until published). Existing rows were backfilled from the current wallet. `admin_release_held_invoice` was dropped; `admin_release_failed_invoice` is the only release path and needs finalized failure evidence.

Consolidation migration `20261229000000_remove_payment_requests.sql` (a new forward migration, applied by hand like the others; nothing earlier was edited):
- Starts with a safety stop: if any invoice has more than one confirmed payment it raises `23505` listing the invoice references and changes nothing (payment records are never deleted or rewritten to resolve it).
- Deletes the removed requests and only the never-submitted payments linked to them (initiated, awaiting_signature, failed or expired, no signature, no refund, no review decision), with their events (the `payment_events_append_only` trigger is disabled and re-enabled inside one `DO` block, atomically). All other request-linked payments (submitted, confirming, requires_review, confirmed, signed, refunded, reviewed) are kept and only lose the reference. The file was edited in place before it was applied anywhere (D-32): a database that already ran the earlier version must not re-run it (SUPABASE_RUNBOOK.md).
- Drops the standalone Payment Requests feature with no data preserved: table `payment_requests` (with its policies, indexes, triggers), column `payments.payment_request_id` (with its foreign key and indexes), and the functions `create_payment_request`, `get_payment_request`, `list_payment_requests`, `request_json`, `snapshot_request_recipient`. Confirmed, refunded or reviewed payments that referenced a request stay as ordinary payments; the unconfirmed ones are deleted (see above).
- Redefines, without any request branch, the functions that mentioned requests: `guard_payment_update`, `enforce_payment_recipient_snapshot`, `sync_after_payment_update`, `create_payment`, `record_submission`, `settle_payment`, `payment_receipt`, `admin_review_queue`, `admin_review_detail`. Admin review `payment_type` is now `invoice` or `username`.
- Adds `invoice_transition_allowed(from, to)` and trigger `invoices_transition_guard`: draft goes to open or cancelled; open goes to processing, expired, cancelled, paid or underpaid; processing goes to open, expired, paid or underpaid; paid, underpaid, expired and cancelled are final. The TypeScript map `INVOICE_TRANSITIONS` in `src/lib/invoices/types.ts` is the single application definition and a test compares both for every pair. The stored code `open` is shown as Awaiting Payment.
- Adds the unique partial index `payments_one_confirmed_per_invoice` (one successful transaction per invoice). Underpaid cannot be topped up because only an `open` invoice accepts a payment. Overpayment is recorded in `payments.settlement_evidence` (`actual_usdc`, `excess_usdc`) and `output_usdc_value`; the invoice recipient snapshot trigger stays as before.

## Migration audit (identifiers and ordering, 2026-12-28)

Scope: all 18 files in `supabase/migrations` (`20261211000000` to `20261228000000`). No migration was renamed, edited or deleted.

- **Uniqueness:** 18 distinct 14 digit versions and 18 distinct names. No duplicate or conflicting file. After all migrations, `pg_proc` in `public` has 76 functions and no overloaded name, so no `create or replace` with a changed signature left a stale twin.
- **Ordering:** versions rise strictly by one day per file (`20261211000000` ... `20261228000000`) and match git commit order (each file was added in the commit of its feature, oldest first, all dated 2026-12-10). Filename sort equals version sort, which is what both test harnesses and the runbook use.
- **Supabase CLI tracking:** the CLI reads `<digits>_<name>.sql`, records the numeric prefix in `supabase_migrations.schema_migrations` and applies in ascending version. All files match `^\d{14}_[a-z0-9_]+\.sql$`. The repo has no `supabase/config.toml` (CLI not initialised), so the SQL editor or `supabase db push --remote` after `supabase init` and `supabase link` are both usable (on CLI v2 use `supabase db push`). The versions are future dated (December 2026). That is valid, and it affects only later creation: `supabase migration new` stamps the current time, which would sort before `20261228000000`, and `supabase db push` rejects a local migration older than the last remote one unless `--include-all` is passed. New migrations must therefore be created by hand with a version greater than `20261228000000` until the real date passes it.
- **Dependencies:** every file applies on top of its predecessors with no forward reference. Applying the whole set in order succeeded on a clean PGlite database (`npm test`, 757 passed) and on a clean real PostgreSQL database (`npm run pg:test`, 44 passed). Later files that change functions (`20261221`, `20261222`, `20261224`, `20261226`, `20261227`) redefine them with `create or replace` or drop them explicitly after the objects they use exist. Policies are only created in `20261211000000`, together with their tables; later files add tables with RLS in the same file.
- **Idempotency:** functions use `create or replace`. Tables, columns and indexes use `if not exists` in most later files; some constraint, trigger and early table statements are not re-runnable. The project convention is apply once, in order, never re-run, so this is not treated as a defect.
- **Applied environments:** git history and HANDOFF.md show no application to any hosted environment. Only PGlite and local test PostgreSQL ran them, so renaming would be safe, but no rename is needed.
- **Correction needed:** none.
- **Hosted application is still outstanding.** Applying them to Supabase, the post-migration checks and the hosted RLS checks in SUPABASE_RUNBOOK.md remain to be done.
- **Guard:** `tests/unit/migration-identifiers.test.ts` asserts the filename format, unique and strictly ascending 14 digit versions, unique names and valid timestamps.

## Preferred currency (2026-12-30)

Migration `20261230000000_preferred_currency.sql` (applied after `20261229000000`):
- `profiles.preferred_currency text not null default 'USD'` with check `profiles_preferred_currency_supported` (`NGN`, `USD`, `EUR`). Every existing account becomes USD. The list mirrors `FIAT` in `src/lib/market/fx.ts` and a unit test keeps them equal.
- Functions `get_preferred_currency(uuid)` (returns the code, or null when the account does not exist) and `set_preferred_currency(uuid, text)` (outcome `updated`, `invalid_currency` or `not_found`). Both are revoked from `public`, `anon` and `authenticated`: service role only. The column is not in the authenticated update grant, so a client cannot write it directly.
- Not verified on hosted Supabase (PGlite and local PostgreSQL only).

## Embedded wallets and passkey objects are unused (D-50)

Embedded wallets (Openfort) and the Paydeck passkey check were removed from the app. No migration was added or changed. These stay in the schema and nothing in the app reads or writes them: `wallets.wallet_kind` (every wallet is `external`), `replace_wallet_with_kind`, the tables `passkey_credentials`, `passkey_challenges`, `passkey_settings`, `passkey_reset_email_checks` and `passkey_reset_requests`, and all `passkey_*` SQL functions. `20261231000000_embedded_wallets.sql` also holds objects that are in use (`profiles.recipient_gets_default` and its functions, the Send as is readers), so it must stay applied. The passkey migrations (`20261231010000`, `20261231020000`) are left as they are, applied or not, because nothing depends on them.

## Embedded wallets release (2027-01-10)

Migration `20261231000000_embedded_wallets.sql`, additive, applied after `20261230000000`:
- `profiles.recipient_gets_default` (`send_as_is` default, `convert_usdc`) with service role only `get_recipient_gets_default` and `set_recipient_gets_default`.
- `wallets.wallet_kind` (external or embedded) and `replace_wallet_with_kind` (swap and kind in one transaction).
- Replaced SQL json functions (`merchant_sales`, activity and admin review) return `output_mint`, exclude Send as is from USDC totals, `merchant_sales` adds `sent_as_is_payments`.
- For Send as is (`jupiter_router = 'direct_token'`) `payments.output_usdc_value` holds token base units. `payments.recipient_user_id` is null for an address recipient with no Paydeck account.
- `create_refund` refuses a confirmed Send as is payment (`direct_token`) in SQL too.
- Tested on PGlite only, not on hosted Supabase. The app treats missing columns and functions as off (embedded hidden, Send as is refused, recipient gets `convert_usdc`).

## Paydeck passkey check (2027-01-11)

Migration `20261231010000_passkey_send_check.sql`, additive, applied after `20261231000000`. Neither migration is applied in production yet.
- Tables `passkey_credentials` (credential id, SPKI public key, counter, per account, maximum 3), `passkey_challenges` (SHA-256 hash of the challenge, purpose, reference, expiry, consumed time) and `passkey_settings` (enabled flag per account). All are server only: RLS on and no client privileges.
- Service role only SQL functions: `passkey_state`, `passkey_list_credentials`, `passkey_get_credential`, `passkey_issue_challenge`, `passkey_consume_challenge` (atomic single use), `passkey_add_credential`, `passkey_record_assertion`, `passkey_set_enabled` (refuses enabling without a verified credential).
- Audit events `passkey_check_enabled` and `passkey_check_disabled`.
- Migration `20261231000000` was kept provider neutral. Its Privy mentions were comments and were edited in place because it is unapplied.
- Tested on PGlite and local PostgreSQL only, not hosted Supabase.

### Passkey check reset
Migration `20261231020000_passkey_reset.sql`, additive, applied after `20261231010000`. Tables `passkey_reset_email_checks` (15 minute single use proof) and `passkey_reset_requests` (status pending, cancelled, completed or superseded, `completes_at = requested_at + 48 hours` enforced by a check constraint, one pending per account by a unique partial index). Service role only functions: `passkey_reset_record_email_check`, `passkey_reset_request`, `passkey_reset_cancel`, `passkey_reset_complete`, `passkey_reset_due`, `passkey_reset_pending`, `passkey_reset_set_notification`. Audit events `passkey_reset_requested`, `passkey_reset_cancelled`, `passkey_reset_completed`, `passkey_reset_superseded`. Completion also writes `passkey_check_disabled`.

### One way Merchant upgrade
Migration `20261231030000_merchant_one_way.sql`, additive and idempotent, applied after `20261231020000`. Trigger `profiles_account_type_one_way` (before update of `account_type` on `public.profiles`) raises a `check_violation` error when an account goes from merchant to personal. Personal to merchant and every other profile change are unaffected.

### Activity counterparty address and paying token
Migration `20261231040000_activity_counterparty_tokens.sql`, additive and idempotent, applied after `20261231030000`. `payments` gains nullable `input_symbol` (1 to 64 characters), `input_name` (1 to 128) and `input_decimals` (0 to 30), the identity of the token the payer paid with. `create_payment` stores them for new payments (values that are too long are cut, a bad decimals value becomes null). Older rows keep null and the app looks them up at page load. `list_user_payments` (still `language sql`, `stable`, same arguments, same service role only grants) keeps every old field and adds at the end `counterparty_address` (the recipient wallet when the user is the payer, the payer wallet when the user is the recipient), `input_symbol`, `input_name` and `input_decimals`. The address is the only thing exposed about the other side besides the username: no email, no user id. The trigger `guard_payment_input_token` lets each of the three columns be filled once (null to a value, so an older row can be filled) and refuses any later change. `guard_payment_update` and its protection of `payer_wallet_address`, `input_mint` and the other order fields are untouched. The function returns jsonb, so before the migration the same call simply lacks the new keys.

### Refunds for invoice payments only
Migration `20261231050000_refund_invoice_only.sql`, additive and idempotent, applied after `20261231040000`. `create_refund` keeps its signature, grants and every earlier check, and now raises `refund_not_allowed` when `payments.invoice_id` is null (a Normal Pay payment). The application refuses the same case first with 409 `refund_not_allowed`.
