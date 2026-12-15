# Testing Strategy and Acceptance Criteria

## Test layers

### Unit tests
- Username normalization and uniqueness.
- Currency conversion and minor-unit handling.
- Exact decimal/base-unit arithmetic.
- Invoice minimum settlement comparison.
- Payment and invoice state transitions.
- Token eligibility threshold logic.
- CoinGecko freshness classification.
- Token-2022 extension allowlist/rejection.
- Idempotency and duplicate signature logic.
- Refundable amount calculation.

### Integration tests
- Supabase Auth signup, email verification, login, reset.
- Username login without email leakage.
- SIWS challenge creation, signature verification, expiry, replay rejection.
- RLS policies for owners, unrelated users, guests, and server role.
- CoinGecko adapter response validation, cache, rate limit, stale data.
- Jupiter order request validation and response parsing.
- Jupiter execute handling and ambiguous outcomes.
- RPC transaction parsing and independent verification.
- Atomic invoice consumption under concurrent attempts.
- Refund lifecycle.

### End-to-end tests
- Complete signup and onboarding.
- Email/username login.
- SIWS login for linked wallet.
- Personal-to-personal payment.
- Personal-to-merchant payment.
- Merchant-to-personal payment.
- Merchant-to-merchant payment.
- Merchant invoice creation and guest checkout.
- Permanent receive QR.
- Invoice QR/payment link.
- Normal Pay by username and QR (no payment request feature exists).
- Removal of Payment Requests: `tests/unit/payment-requests-removed.test.ts` (repo scan, removed routes and files, order schema, status model and labels, expiry options, tolerance and minimum), `tests/integration/payment-requests-removal.test.ts` (migration applies on data that references requests, request objects are gone by `information_schema` and `pg_proc`, invoice transition map matches SQL for every pair, invalid transitions rejected, one confirmed payment per invoice, snapshot immutability, merchant only creation).
- Underpaid invoice behavior.
- Overpayment behavior.
- Full and partial refund.
- Expired quote and invoice behavior.
- Wallet disconnect before signing.
- Transaction submitted but frontend/backend times out.
- Mobile wallet connection and signing.

## Mandatory wallet matrix

| Wallet | Priority | Required tests |
|---|---|---|
| Phantom | Mandatory | connect, SIWS/message sign, transaction sign, payment, verify |
| Solflare | Mandatory | connect, SIWS/message sign, transaction sign, payment, verify |
| Jupiter Wallet | Target | same flow where supported |
| Backpack | Target | same flow where supported |
| Trust Wallet | Target | same flow where supported |

Test desktop and mobile independently. Wallet Standard auto-discovery is preferred where supported but is not proof of compatibility. Mobile uses the documented wallet deeplink flow (Phantom, Solflare, Backpack) or open in app links. Mobile Wallet Adapter is not used (evaluated 2026-12-10, see AUTH_WALLET.md). Record actual versions/devices and outcomes.

Refund compatibility results for each wallet are recorded in the matrix in `AUTH_WALLET.md`. Automated coverage is `tests/unit/refund-capability.test.ts` (capability detection, unsupported methods, signer authorization, error mapping), `tests/unit/refund-transfer.test.ts` and `tests/integration/refunds.test.ts` (transaction build, refund validation, full and partial limits, references and audit). Real wallet tests: all Not tested.

## Mainnet verification

Before claiming live payment functionality:
- use a low-value controlled Mainnet payment,
- confirm payer signs in wallet,
- confirm Jupiter `/order` + `/execute` behavior,
- verify receiver delivery to merchant USDC ATA,
- test missing ATA path and rent display if safely possible,
- verify actual transaction at finalized commitment,
- confirm backend marks payment/invoice only after independent verification,
- capture transaction signature and evidence in a secure handoff record.

Do not publish secrets or unnecessary personal information in test evidence.

## Phase 6 verification and settlement tests

- `tests/unit/tx-evidence.test.ts`: SOL input from evidence, fee and ATA rent separation, over-authorization, unrelated and hidden transfers, missing metadata, wrong signer, mint and recipient, SPL equivalents.
- `tests/unit/settlement-verify.test.ts`: exact, 99.5% boundary, one unit below, overpayment, zero and invalid values, rounding, BigInt range, bps parsing.
- `tests/unit/rpc-fallback.test.ts`: fallback only on unreachable or non-2xx primary.
- `tests/integration/phase6-settlement.test.ts` (PGlite): `settle_payment` for invoices, evidence record, TypeScript and SQL rule agreement, ambiguous execute reconciliation, missing transaction data, duplicate signature.
- `tests/unit/retry-policy.test.ts`: backoff values 30 to 3600 and cap, determinism, `bearerMatches` (constant time compare, disabled when unset or short).
- `tests/integration/reconcile-retries.test.ts` (PGlite): immediate success, tx not yet available, not finalized, temporary RPC failure, repeated attempts with exact backoff, simulated restart (new store and deps, state only in the database), scheduled recovery, opportunistic processing, bounded batch, duplicate concurrent scheduler runs, lease expiry, resolved payments excluded, permanent failure to Requires Review, exhaustion to Requires Review, attempt log access (service role only, append only), unauthorized and authorized endpoint calls.
- `tests/integration/invoice-drafts.test.ts` (PGlite): draft creation, rejection of other start states, drafts not payable (service and SQL), guest and payer see not found, publish validation and transition, settlement recomputed and expiry started at publish, no expiry while draft, normal expiry after publish, cancel from draft, RLS read isolation, no return to draft, upgrade over existing rows (migration applied on seeded data).
- `tests/integration/wallet-replacement.test.ts` (PGlite, real ed25519 test keypairs): success with challenge consumed and audit row, reused challenge, invalid signature, wrong domain and nonce, expired challenge (service and SQL), wallet linked to another account (challenge left unspent), challenge for another account or address, client roles cannot call `replace_wallet`, direct update, insert and delete by clients denied, service role cannot change `address` or `user_id` outside the function, historical payment rows byte for byte unchanged. Unauthenticated and unverified checks are in the route code (session and email checks) and are not covered by an HTTP level test because routes need a live Supabase session; this is a gap.
- `tests/integration/admin-review.test.ts` (PGlite): admin lookup (enabled, disabled, merchant), admin functions reject non admins, RLS and grants block merchants and anon, queue and detail contents, decision schema, Unresolved and Suspicious audit rows, Verified successful settling through the shared path, insufficient evidence and RPC outage staying in Requires Review, Verified failed (permanent, contradicted by chain, RPC down), invalid transitions, database refusal to record Paid without verification, audit constraints, audit immutability (update, delete, truncate).
- `tests/unit/admin-routes.test.ts`: anonymous and non admin get 404 on every admin route and page, cross site POST refused, strict body validation.
- Fixtures are hand built jsonParsed shapes, not live Mainnet transactions. Live verification is still blocked (no RPC, wallet or funds).

## Critical acceptance criteria

1. No private key or seed phrase is ever collected or stored.
2. Recipient wallet is always resolved server-side.
3. CoinGecko is the exclusive market-data provider.
4. Jupiter is used only for route construction/execution.
5. Unsupported/stale/low-liquidity tokens are rejected.
6. Unsupported Token-2022 extensions are rejected.
7. Payment is not considered final from client state alone.
8. Backend verifies finalized transaction, recipient, USDC mint, amount, invoice association, and duplicate signature.
9. One invoice cannot be paid twice as one settlement.
10. Underpaid payment consumes invoice and cannot be topped up.
11. Guest can pay merchant invoice without creating an account.
12. Guest cannot access account-only features.
13. RLS prevents cross-user data access.
14. Phantom and Solflare pass mandatory flows.
15. Landing page explains product, includes clear CTAs, and uses accurate product mockups.
16. UI meets responsive and accessibility requirements.
17. No unresolved critical/high severity issue remains at release.

## Phase 6 review follow-ups (2026-12-21)

- Tolerance: 100 bps accepted, 101 and 10000 rejected in the parser, `config:check` and `minimumFor`; the largest tolerance never accepts less than 99%.
- Admin Verified failed: the invoice stays `processing`, release needs the second step and an explanation, a non-admin cannot release, a system-failed payment still releases its invoice, the audit row and the failure roll back together, unrecorded re-verifications are listed.
- Invoice settlement after `expires_at` while the payment is in flight still marks the invoice Paid.
- Retry window is longer than 24 hours (`retry-policy.test.ts`). `recent-auth.test.ts` covers the sign-in freshness rule.
- **Concurrency limit:** the claim, lease and settle tests run on a single-connection PGlite, so `Promise.all` calls are serialized. They prove the logic, not `for update` lock contention. Before launch, run the claim and settle checks against a real Postgres (a staging Supabase project) with parallel connections, and record the result in HANDOFF.md. Not done here.
- **Fixtures:** `tx-evidence` tests use hand-built parsed transactions. Real public Jupiter transactions are now in `tests/fixtures/jupiter-mainnet/public-historical` (see "Jupiter fixtures and verifier validation" below). They are not Paydeck payments.

## Phase 6 final verification (FEAT-009, 2026-12-10)

### Real results from the final run
| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm test` | 33 files, 498 tests pass (baseline at FEAT-008 was 489 tests in 32 files, plus 9 config check tests) |
| `npm run build` | Pass |
| `npm run config:check` | Exit 1: every required variable except `NEXT_PUBLIC_SOLANA_NETWORK` is empty. This is expected here and is the recorded BLOCKED state |

### Test result types (kept separate on purpose)
| Type | Status | Notes |
|---|---|---|
| Unit (vitest, no I/O) | Passing | `tests/unit/*`. Includes `config-check.test.ts` |
| PGlite integration (embedded Postgres, real migrations) | Passing | `tests/integration/*`. PGlite is single connection, so true parallel races are simulated. Not a hosted Supabase |
| Hosted Supabase (RLS, auth, email, SMTP, redirects, migrations on real Postgres) | Blocked by missing credentials or infrastructure | Missing: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` and a Gmail app password in the Supabase dashboard. Runbook: SUPABASE_RUNBOOK.md |
| Live API (CoinGecko, Jupiter, Solana RPC) | Blocked by missing credentials or infrastructure | Missing: `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL`, `SOLANA_RPC_URL`. `JUPITER_API_KEY` and `JUPITER_API_BASE_URL` are optional (keyless tier) but no live call was made. All provider fixtures are hand built |
| Wallet (Phantom, Solflare, Jupiter Wallet, Backpack, Trust Wallet) | Not tested | Tables in AUTH_WALLET.md and MAINNET_ACCEPTANCE.md |
| Mainnet (real low value payment, finalized verification, refund) | Not tested | User performed only. Procedure: MAINNET_ACCEPTANCE.md |

A unit or PGlite pass never counts as evidence for the hosted Supabase, live API, wallet or Mainnet rows.

## Jupiter fixtures and verifier validation (FEAT-005, 2026-12-10)

Three classes of transaction data, never mixed. Each test file and fixture folder names its class.

| Class | Location | Proves Paydeck compliance |
|---|---|---|
| Synthetic | `tests/fixtures/solana.ts`, `tests/unit/jupiter-synthetic-coverage.test.ts`, `tx-evidence.test.ts`, `payment-verify.test.ts` | No. Hand built, tests the decision rules. |
| Public historical Jupiter | `tests/fixtures/jupiter-mainnet/public-historical/` (9 real finalized Jupiter v6 transactions, `manifest.json`), `tests/unit/jupiter-public-historical.test.ts` | No. Strangers' swaps, none paid a Paydeck recipient. They test real shapes and show real data is not accepted by accident. |
| Paydeck acceptance | `tests/fixtures/jupiter-mainnet/paydeck-acceptance/` | Yes once captured. **Empty. Paydeck mainnet acceptance has not been performed**, and a test fails if a fixture appears here without the class being deliberately updated. |

### Public historical fixtures
Fetched 2026-12-10 from the public RPC `https://api.mainnet-beta.solana.com` (no credentials, `getTransaction`, `jsonParsed`, `finalized`, `maxSupportedTransactionVersion 0`), found with `getSignaturesForAddress` on `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`. Only `meta.logMessages` and `meta.rewards` were removed. Contents: a wrapped SOL input swap with and without address lookup tables, an SPL input swap crediting the signer's own USDC account (two routes, one multi hop), swaps crediting USDC to two or three accounts, one with an associated token account instruction, one with a large signer lamport change, and one failed transaction (custom program error 6001). They cover top level and inner instructions, account keys loaded from lookup tables, token balance changes, SOL changes, fees and success or failure.

### Separate assertions
Structure parsing, actual USDC received (independent balance delta measurement), intended recipient (the real owner of a credited account stands in, **parse test only**), invoice association (payer, recipient, order blockhash and signature binding), settlement minimum (`evaluateSettlement` on measured amounts, Underpaid never promoted) and duplicate prevention (unique signatures here, database uniqueness in `payments-db.test.ts` and `phase6-settlement.test.ts`) are separate tests.

### What the real data showed
- Every real transaction parses with the RPC schema, and lookup table accounts are already part of `accountKeys` in `jsonParsed` output, so the verifier needs no separate lookup table resolution. Loaded accounts are never signers.
- Two real swaps with the signer's own USDC associated account verify and the measured credit equals the independent balance delta. Their input is the real fall of the input token balance, and the fee is not counted.
- USDC sent to token accounts that are not the recipient's associated token account is rejected (`wrong_destination_account`), also when the account owner is the intended wallet. Paydeck settles only to the recipient's associated token account. Public Jupiter swaps often credit other kinds of accounts, so this is stricter than the swap itself and by design.
- A real transaction with several USDC credits and SOL transfers by the signer is rejected (`unrelated_transfer`). An unexplained signer SOL change is rejected (`unexplained_sol_debit`). A failed transaction is `failed_onchain`.
- Real data with the pre token balances removed, the fee removed or inner instructions removed is `insufficient_evidence`, i.e. Requires Review.

### Defect found and fixed
If `meta.preTokenBalances` or `meta.postTokenBalances` was missing, the verifier treated the starting recipient balance as zero and credited the whole balance as received, so a recipient who already held USDC could be credited with more than the transaction delivered. `analyzeFinalizedTransaction` now returns `insufficient_evidence` with reason `missing_balances` (Requires Review) when either list is absent. Two new synthetic tests fail without the fix. No existing test was changed.

### Limits (not proven)
- No public sample contained a swap with a wrapped SOL or SOL input paying USDC into the payer's own or a recipient's associated token account, and none created a USDC associated token account. Those patterns, the Token-2022 USDC case, Underpaid amounts and platform fee splits are covered by synthetic tests only.
- Version 1 transactions appear in the Jupiter feed. The public RPC rejects them at `maxSupportedTransactionVersion 0` with error `-32015`. `HttpSolanaRpc` raises `rpc_error`, and the payment service reports verification unavailable and retries (never failed, never Paid). A test covers the mapping. Handling for a real version 1 payment that never becomes readable is the retry window followed by Requires Review. It was not observed on Mainnet.
- A Paydeck order built by Jupiter may differ from these public swaps (taker, receiver, gasless flow). Only the manual acceptance run can show that.

### Capture instructions
See `tests/fixtures/jupiter-mainnet/README.md`. For acceptance fixtures, run MAINNET_ACCEPTANCE.md, then save each Paid transaction JSON in `paydeck-acceptance/` with its payment reference and expected amounts.

## Real PostgreSQL concurrency suite (FEAT-006, 2026-12-26)

PGlite is a single connection, so it cannot show lock waits, deadlocks or unique constraint races. `tests/pg-concurrency` does. It applies every file in `supabase/migrations` to a fresh database on a real PostgreSQL server, after creating stubs for what plain PostgreSQL lacks: the `anon`, `authenticated` and `service_role` roles, the `auth` schema with `auth.users`, `auth.uid()` and `auth.sessions`. Test workers use separate connections, open their transactions first and release them together, so the statements overlap. Calls run as `service_role`, like the server.

### Running it
- `npm run pg:test` (`scripts/pg-test.sh`): installs `@embedded-postgres/linux-x64@19.0.0-beta.20` into `.pg-test/` (git ignored) when missing, runs `initdb`, starts a server on `127.0.0.1:54329`, runs `npm run test:pg`, then stops the server. When run as root it runs PostgreSQL as `nobody` through `runuser`, because PostgreSQL refuses to run as root. Variables: `PG_TEST_HOME`, `PG_TEST_PORT`, `PG_TEST_BIN` (use your own binaries).
- Your own server: `PG_TEST_URL=postgres://user:pass@localhost:5432/paydeck_test npm run test:pg`. The role needs `CREATEDB` and permission to create roles. Each run creates its own database named `<name>_<random>` and drops it afterwards.
- Safety: the suite refuses to run unless the host is `localhost`, `127.0.0.1` or `::1` and the database name contains `test` (`tests/pg-concurrency/guard.ts`, tested in `guard.test.ts`).
- CI: no workflow runs this suite. It needs an embedded PostgreSQL download, so run `npm run pg:test` on a workstation or runner before relying on a new migration set. Last run: 44 passed (2026-12-28). The overlapping sweep test calls `complete_wallet_recovery` directly on purpose, to target SQL idempotency; the route and `sweepDueRecoveries` under overlap are covered on PGlite in `recovery-hardening.test.ts`.
- Plain `npm test` includes the suite files but they are skipped (`describe.skipIf`) without `PG_TEST_URL` and are reported as skipped, not passed.

### Scenarios and invariants
| # | Scenario | Asserted |
|---|---|---|
| 1 | Several workers settle one payment; two payments of one invoice both reach settlement | one `settled` event, one `invoice_paid`, others `already_settled`; second payment gets `invoice_conflict` and `requires_review`; one confirmed payment per invoice |
| 2 | Same signature on two payments; same payment submitted twice | signature bound once, loser rolled back (no signature, no event); one `submitted` event |
| 3 | Submission versus reconcile claim and settlement; submission versus unsigned expiry | one consistent final state, invoice follows the payment, never confirmed without a signature |
| 4 | Two cancellations; cancel versus submission; two submissions; identical transitions | one winner, no cancelled invoice with a submitted payment, one audit event |
| 5 | Admin release versus settlement; two admins; release versus signing of a second order | exactly one of settled or released, one decision row, no double release, rejected attempts audited, no deadlock |
| 6 | Two replacements; same challenges twice; two recovery requests; two completions; recovery versus replacement; cancel versus complete; two admin reviews | one wallet change, one audit record, challenges spent once, sessions revoked once, one pending request, one decision |
| 7 | Two accounts register the same wallet (direct, replacement, recovery) | one owner per address, loser keeps its own wallet, loser audit rows rolled back or the request rejected and audited |

Most scenarios repeat 12 rounds with fresh data. The deadlock case is forced deterministically (one transaction holds the second order's row lock while the release starts, polled through `pg_stat_activity`).

### Findings
The first run on a real server failed three tests and exposed two real defects, both fixed in migration `20261226000000` (see CHANGELOG.md): a deadlock between `admin_release_failed_invoice` and `record_submission`, and a raw unique violation instead of `wallet_unavailable` when two accounts took one address at the same time. No duplicate settlement, duplicate signature processing, double release or unauthorized wallet reassignment was found.

### Limits
- Local PostgreSQL 19 beta from an npm package, not hosted Supabase. Supabase specific behavior (PostgREST, real `auth` schema, pooler, replication) is stubbed or absent.
- Statement level timing differs from production latency. The barrier makes overlap likely, not guaranteed, except in the forced deadlock case. Repeated rounds raise the odds of catching a rare interleaving.
- Application code that sits above the SQL functions (retry, RPC error mapping) is not covered here.

## Recovery completion, sweep and merchant admin tests (2026-12-28)

Files: `tests/integration/recovery-hardening.test.ts` (PGlite with the real migrations, real route handlers, SQL called through the same service functions the routes use), `tests/integration/wallet-change.test.ts` (earlier flow tests), `tests/pg-concurrency/wallets.test.ts` (real PostgreSQL, independent connections).

Time: requests are created with an injected `now` and completed with an injected `now`, or created at an offset from the real clock (for example 49 hours ago) when the route uses the database clock. No test waits.

| Area | Where |
| --- | --- |
| Cooldown (1 ms early fails, exactly 48 h completes), eligible completion, cancelled, completed twice, rejected (admin and wallet unavailable), invalid or missing replacement wallet, invalid state transitions, terminal state, wallet and verified time, audit rows, rollback after a database failure | `recovery-hardening.test.ts` "recovery completion" |
| Sweep route: missing or wrong credentials (403), no strong secret configured, reconcile and cron secrets on POST and GET, empty, one, several, cancelled, completed and not yet due ignored, merchant awaiting approval, approved merchant inside the cooldown, approved merchant after the cooldown, repeated sweeps, overlapping sweeps, one failing request among others, 500 body without internals | "internal sweep route" |
| Merchant admin routes: 404 for anonymous and non admin, list, approve, reject, self review (409), missing reason or evidence (400), duplicate and opposite decisions (409), overlapping decisions, decision after the merchant cancelled, merchant recovery blocked until approval | "merchant recovery admin routes" |
| Competing completions and decisions on separate connections: overlapping sweeps, rejection versus completion, approval versus cancellation, three admins, self review race, rollback of the whole completion on a late failure, session revocation scope | `tests/pg-concurrency/wallets.test.ts` "recovery hardening" |

Session revocation: `complete_wallet_recovery` runs `delete from auth.sessions where user_id = ...` when `auth.sessions` exists. The tests create a stand in `auth.sessions` table and show that all sessions of the recovering account are deleted in the same transaction as the wallet change, that sessions of other accounts remain, and that nothing is deleted when completion fails or is refused. **Hosted Supabase session invalidation is NOT verified.** Whether the deleted sessions stop working for access tokens that are still valid until expiry, and whether refresh tokens are rejected, can only be checked against a real Supabase project and has not been done. Treat that as an open item for staging.

Limits: PGlite runs one connection, so the "overlapping" tests there only show that serialized duplicates are harmless. Lock behavior is proven by the PostgreSQL suite. The routes call the service with a mocked session and the PGlite database. No hosted Supabase, SMTP or browser was used.

Defect found by these tests: one failing request aborted the whole sweep (see CHANGELOG 2026-12-28). Fixed in `sweepDueRecoveries`.

## Reconcile workflow test (FEAT-007, 2026-12-26)
`tests/unit/reconcile-workflow.test.ts` parses `.github/workflows/reconcile.yml` with the `yaml` package and asserts: five minute schedule and `workflow_dispatch`, empty permissions, a job timeout of at most 10 minutes, a concurrency group without cancel in progress, no `uses:` (no third party actions), POST with the secret only in the `Authorization` header, no secret in a URL, query or echo, only the two documented secrets, failure on missing secrets and non 2xx, and unchanged `vercel.json` crons. Overlap safety of the sweep itself is covered by `tests/integration/reconcile-retries.test.ts` and `npm run pg:test`.

`actionlint` 1.7.7 (downloaded from its GitHub release) reported no findings on the workflow. It is not a repository dependency. The workflow was never run on GitHub: that needs the secrets and a pushed default branch (Not tested).

## Scheduler coordination (2026-12-28)
`tests/unit/reconcile-workflow.test.ts` now asserts that a missing `PAYDECK_RECOVERY_URL` emits a `::warning::` annotation (and no `::notice::`) and exits 0, while the reconcile job never exits 0 on a missing secret. Existing tests cover independence of the jobs, timeouts, concurrency groups, secret handling, sweep overlap (`reconcile-retries.test.ts`, `recovery-hardening.test.ts`, `npm run pg:test`). No other gap was found, so no other tests were added.

## Mobile deeplink flow tests and device notes
Automated (no device): `tests/unit/wallet-deeplink-protocol.test.ts`, `wallet-deeplink-flow-store.test.ts`, `wallet-deeplink-return.test.ts`, `wallet-deeplink-payment.test.ts`, `supported-wallets.test.ts`, `refund-capability.test.ts`. They play the wallet with a simulated keypair (encrypted round trips, tampering, single use, expiry, address mismatch, URL length, redirect validation). They prove the code follows the documented protocol, not that any real wallet accepts it.

Device tests are all `implemented, untested on device`. Run the checklist in HANDOFF.md on Android Chrome, another Android browser and iOS Safari, with small Mainnet amounts. Record wallet version, OS, browser and whether the redirect reopened the same tab. Jupiter Wallet and Trust Wallet have no return path to test, only the install link.

## Checkpoint 2: return destinations and guest invoice checkout
- `tests/unit/return-to.test.ts`: validator accept list, query allowlist, open-redirect corpus (50 inputs), proxy login and signup URL builders as pure functions, `/auth/callback` redirects with a mocked session client. `tests/unit/auth-confirm.test.ts`: `/auth/confirm` recovery, signup, unsafe next, invalid type and token, verifyOtp failure, code fallback.
- `tests/integration/guest-invoice.test.ts` (PGlite, FakeRpc, Jupiter and eligibility doubles that throw if called): direct USDC transfer content, USDC-only, strict request schema, ignored amount, spendable balance cases, RPC outage, recipient account creation, idempotency, uniform unavailable responses for unknown/draft/expired/cancelled/paid across service, order route and public GET, rate limits, cross-site refusal, RPC broadcast and independent finalized verification to Paid, execute idempotency, tampered message, duplicate signature, ambiguous broadcast, wrong destination, expired order, 401 for unauthenticated `/api/payments/order` and `/api/recipients/resolve`, and no guest swap path.
- Existing swap tests that used a guest payer now use an account payer.
- Not verified: browser rendering and the wallet connect and sign flow for guests (no DOM test environment, no device), a live RPC `sendTransaction` and `getAccountInfo` jsonParsed response, a real Phantom or Solflare signing a direct transfer.

## Checkpoint 3: portfolio, mint search and eligibility
- `tests/unit/portfolio.test.ts`: aggregation across accounts and programs, decimals, zero balance, zero fiat, missing price, not indexed, preferred currency (USD, NGN, EUR), frozen accounts, logo host allowlist, partial and unavailable providers, cap on priced mints, every mint search outcome, dedupe with the portfolio. Fixtures in `tests/fixtures/portfolio.ts` (hand written, not real data).
- `tests/unit/payment-eligibility.test.ts`: balance, frozen, settlement, liquidity 50,000, volume 10,000, impact 0.5 and 1, stale 5 min boundaries; Token-2022 extension matrix and transfer fee accounting; freshness actions at 2 and 5 min; server recheck falls back only to data within 2 min.
- `tests/unit/rpc-token-accounts.test.ts`: both token programs, malformed entries fail the read, fallback RPC.
- `tests/unit/provider-boundaries.test.ts`: source scan that Jupiter hosts and imports stay in the Jupiter adapter and away from market and token routes, RPC modules do not touch CoinGecko, plus logo host and CSP checks.
- `tests/integration/payment-service.test.ts`: order creation rejects an insufficient balance server side.
- Not verified: live `getTokenAccountsByOwner` and CoinGecko responses, browser rendering of the selector, Token-2022 transfer fee behavior with a real Jupiter route.

## Checkpoint 4: automatic invoice input calculation
- `tests/unit/invoice-calc.test.ts`: first try success, requote from the shortfall ratio, cap of 4 quotes, last attempt success, exact minimum and one base unit below, minimum step of one base unit, tiny and huge amounts, insufficient balance (before and after a requote), no price, time budget, zero output, 429 propagation, Token-2022 transfer fee, never "ok" below the minimum.
- `tests/integration/invoice-input-calc.test.ts` (PGlite): tampered client amount ignored, requote count, no payment row after exhaustion, balance stop without a Jupiter call, stale CoinGecko, no route, network failure and 429 without extra quotes, rent read through the RPC double (`getMinimumBalanceForRentExemption`), separate fee rows, execute revalidation (`order_insufficient`, Jupiter never called), normal Pay unchanged.
- `tests/unit/invoice-checkout-contract.test.ts`: no ExactOut or other Jupiter endpoint in `src`, schema, source level UI checks (no DOM environment), review rows.
- `tests/unit/wallet-deeplink-payment.test.ts`: an invoice return flow sends no amount.
- phase4 and phase6 settlement tests now use a market price of 50 USD so the calculated input equals the old fixed 0.1 SOL; the finalized transaction fixture spends the calculated input.
- Not verified: live Jupiter `/order` behaviour for the requote (output linearity, RTSE slippage), live CoinGecko, browser rendering, real wallets.

## Checkpoint 5: QR scanner
Automated (no DOM environment exists, jsdom was deliberately not added): `tests/unit/qr-parse.test.ts` (accepted payloads, a rejection corpus covering other origins, lookalike hosts, credentials, javascript:, data:, solana:, intent:, query amounts, fragments, percent escapes, dot segments, Unicode lookalikes, zero width and bidi characters, oversize, non strings; routing for signed in and signed out) and `tests/unit/qr-scanner-controller.test.ts` (fake media devices and tracks: no permission request before start, rear camera constraint and its fallback, an error code for each DOMException name, insecure context and missing API, track stop on stop, destroy, complete, failed open and a stream that arrives after stop, single instance lock, duplicate result suppression with cooldown, camera switching and failure). `tests/unit/csp.test.ts` covers `media-src`.

**NOT verified (needs people and devices):** real cameras on desktop and mobile; iOS Safari (including home screen web apps), Chrome Android, desktop Chrome, Firefox, Edge; the browser permission prompt and denial recovery text; rear camera selection on multi camera phones; the video element and canvas glue in `src/features/scanner/frame-source.ts` and the React component; native `BarcodeDetector` versus jsqr read rates on screens, prints, glare and low light; the deployed `Permissions-Policy` header reaching the browser.

**Manual check:** on an HTTPS deployment open `/`, press Scan QR code, confirm the prompt appears only then; scan an invoice QR (`/app/invoices/<ref>`) and a receive QR (`/app/receive`) while signed in and signed out; scan a QR with an external URL and confirm the rejection message and no navigation; deny permission and confirm the paste fallback; close the panel and confirm the browser camera indicator turns off; open and close twice quickly; switch cameras on a phone; repeat in Safari, Firefox and Chrome Android.

## Checkpoint 6 phase wide verification (2026-12-29)

Results of the final run on this branch (local, no credentials): `npm run typecheck` pass; `npm run lint` pass; `npm test` 69 files passed and 2 skipped, 1120 tests passed and 34 skipped; `npm run build` pass; `npm run pg:test` 44 passed on real Postgres; `npm run config:check` static checks pass, live checks BLOCKED because required variables are unset (exit 1).

Added: `tests/unit/env-boundary.test.ts` (public variable allowlist, client components never read server names, `settle_payment` reachable only from the server store, built bundle scan, cron routes) and anon denial tests in `tests/integration/rls.test.ts`. Settlement, verification, duplicate signature, Requires Review, expiry after submission, refund capability and admin review behaviour were already covered (see `phase6-settlement`, `payments-db`, `admin-review`, `refund-capability`).

| Category | Items |
|---|---|
| Verified locally | everything above |
| Verified against test or staging | none |
| Verified live | none |
| Not verified due to environment | Phantom and Solflare (desktop and mobile), CoinGecko, Jupiter, Solana RPC, hosted Supabase, real cameras |

## Approved decisions phase (2026-12-30)
Automated, doubles and PGlite only. Nothing was run against live Supabase, Jupiter, CoinGecko, RPC or a wallet.
- Preferred currency: `tests/integration/preferred-currency.test.ts` (column, default USD, check, functions, grants), `tests/unit/preferences-route.test.ts`, `tests/unit/currency-display.test.ts`; the SQL list equals `FIAT`.
- Direct USDC for signed in payers, SOL fee check, transfer fee tokens and worst case sizing: `tests/integration/direct-usdc-and-fee-tokens.test.ts`, `tests/integration/invoice-input-calc.test.ts`, `tests/unit/invoice-calc.test.ts`, `tests/unit/transfer-fee.test.ts`, `tests/unit/eligibility-route-usdc.test.ts` (the eligibility route itself is not unit tested beyond this).
- Portfolio batching, top 50 and the 300 mint ceiling: `tests/unit/portfolio.test.ts`, `tests/unit/market-client-service.test.ts`, `tests/unit/token-list-visible.test.ts`, `tests/unit/rpc-token-accounts.test.ts`.
- Public order rate limit (abuser does not drain the invoice bucket, no wallet lockout): `tests/unit/public-order-limit.test.ts`, `tests/integration/guest-invoice.test.ts`. Legacy guest quote replay (`order_outdated`): `tests/integration/guest-invoice.test.ts`. Removal migration keeps in-flight and signed payments: `tests/integration/payment-requests-removal.test.ts`. Swap order without `worstCaseUsdcBaseUnits`: `tests/integration/direct-usdc-and-fee-tokens.test.ts`.
- Execute 401 without credentials and the `guestWallet` proof: `tests/integration/guest-invoice.test.ts`, `tests/unit/execute-failure.test.ts`; replace wallet stash binding: `tests/unit/wallet-deeplink-return.test.ts`, `tests/unit/wallet-deeplink-payment.test.ts`.
- Landing scanner removal: `tests/unit/landing-no-scanner.test.ts` (reads source files, deterministic).
- Payment Request removal migration, duplicate stop and delete rules: `tests/integration/payment-requests-removal.test.ts`.
- Results on branch `product-model-consolidation`: `npm run typecheck` exit 0, `npm run lint` exit 0, `npm test` 79 files passed and 2 skipped (81), 1232 tests passed and 34 skipped (1266), `npm run build` exit 0, `npm run pg:test` 3 files and 44 tests passed, `npm run config:check` exit 1 (expected without credentials; the new variables show as not set and optional).
- NOT verified: all external behavior (fee token quotes, `otherAmountThreshold` on live orders, CoinGecko multi address responses and credits, rate limit behavior behind a real proxy, hosted Supabase migration run). See MAINNET_ACCEPTANCE.md M to Q.

## Embedded wallets phase (2027-01-10)
- Added tests: `address-recipient`, `embedded-wallets`, `send-as-is-amount`, `received-amount`, `solana-pay` (unit), `send-as-is`, `transfer-request`, `recipient-gets-preference`, `wallet-change` additions (integration), `send-as-is-totals` and wallet additions (pg-concurrency). Final run (2027-01-10): typecheck, lint and build clean; `npm test` 93 files passed (3 skipped files), 1488 tests passed, 41 skipped; `npm run pg:test` 4 files, 51 tests passed.
- Mocked only: RPC (`getAccountInfo`), CoinGecko. No browser, live wallet or real transaction was used.
- **Unverified items:**
  9. No UI was run in a browser (onboarding, Settings, Deposit, Pay, scanner, receipts).
  10. Solana Pay spec details (memo order, references) could not be checked, docs.solanapay.com was unreachable.
  11. Live CoinGecko and RPC behavior for Send as is.

## Openfort embedded wallets and passkey check (2027-01-11, branch openfort-wallets)
- New tests: `tests/unit/embedded-wallets.test.ts` (config gating, CSP, config check, error classification, passkey support detection, lazy loading source scans), `tests/unit/openfort-no-ui.test.ts` (forbidden Openfort UI and APIs), `tests/unit/embedded-tx.test.ts` (signature placement, partially signed, 65 to 64 byte trim), `tests/unit/passkey-webauthn.test.ts`, `tests/unit/passkey-enforce.test.ts`, `tests/integration/refunds-embedded.test.ts`, `tests/integration/passkey-check.test.ts`, `tests/pg-concurrency/passkey.test.ts`. `tests/unit/env-boundary.test.ts` covers the new variables.
- Final run before docs: `npm run typecheck` exit 0; `npm run lint` exit 0; `npm test` 100 files passed and 4 skipped, 1563 tests passed and 44 skipped (the skipped ones are PostgreSQL concurrency files that need `PG_TEST_URL`); `npm run build` exit 0; `npm run pg:test` 5 files, 54 tests passed on real PostgreSQL.
- **NOT verified.** Nothing was run in a browser, with a real Openfort project, a real wallet, a real passkey or authenticator, or live services. This replaces the earlier numbered unverified list for embedded wallets. Specifically:
  1. The Supabase token exchange, and that Openfort accepts Paydeck's Supabase tokens.
  2. Whether `connectOnLogin: false` plus `setActive` reconnects a returning wallet without extra prompts.
  3. Whether `OpenfortProvider` ever opens its modal by itself (for example on needs-recovery).
  4. Passkey creation, the PRF fallback detection (`getClientCapabilities`) and the exact error shape of a PRF failure.
  5. Password recovery on a second device.
  6. That `provider.signTransaction` accepts v0 message bytes of Jupiter orders and returns a 64 or 65 byte signature.
  7. Openfort operation counting against the 2,000 free operations, and the exact shape of the 402 error.
  8. `exportPrivateKey` verification behaviour.
  9. CSP completeness in a real browser (Openfort may need hosts not in its CSP guide).
  10. The Paydeck WebAuthn flows in real browsers (`getPublicKey` availability, RS256 on Windows Hello, counters).
  11. Bundle size effect of the lazy chunk.
  12. The user setup steps in DEPLOYMENT.md.
  13. Hosted Supabase (migrations tested on PGlite and local PostgreSQL only).
  14. The Openfort docs MCP was not reachable from the sandbox. Docs were read from the `.md` pages at https://www.openfort.io/docs/ and the installed package type definitions.
- Earlier unverified items 9 to 11 above still apply to onboarding, Settings, Deposit, Pay, scanner and receipts.

## Export key Reveal step (branch passkey-reset-export)
- `tests/unit/key-reveal.test.ts` (controller: nothing before Reveal, verify then export, 30 second timer, Hide, unmount and in flight export discarded, panel source scan), `tests/integration/passkey-check.test.ts` (fresh confirmation: single use, no side effect, wrong authenticator refused). `tests/unit/openfort-no-ui.test.ts` unchanged and passing. NOT verified in a browser: the Reveal button, the passkey prompt, Openfort verification, tab switch clearing.

## Passkey check email reset (branch passkey-reset-export)
- `tests/unit/passkey-reset-view.test.ts` maps the reset state endpoint to the Settings view (hidden, idle, waiting, completed) and formats the completion time. Backend: reset library and routes, `tests/integration` (PGlite) and `tests/pg-concurrency` (real PostgreSQL) cover request, cancel, completion, supersede and the sweep.
- **NOT verified:** the Settings control in a browser, real email delivery, the real wait. See MAINNET_ACCEPTANCE.md section R.

## Embedded wallets and passkey check removed (D-50)
- Deleted the tests that only covered removed code: `embedded-wallets`, `embedded-tx`, `key-reveal`, `openfort-no-ui`, the `passkey-*` unit tests, the `passkey-check`, `passkey-reset` and `refunds-embedded` integration tests, the WebAuthn fixture, and the `passkey` and `passkey-reset` pg concurrency tests. The unverified items listed in the Openfort, Export key and Passkey sections above no longer apply.
- Updated: wallet-change (no `newKind` cases, the wallet stays external), app shell (no Deposit item), Home actions, route-wallet (no `embedded` id), Tokens page, Settings page, onboarding wallet step (asserts no Create a wallet), env boundary (no `NEXT_PUBLIC_OPENFORT_*`), recovery sweep and guest invoice mocks. The `wallets` pg test keeps the SQL checks for `wallet_kind` and `replace_wallet_with_kind`, because the migration stays.
- Result: see CHANGELOG.md for the typecheck, lint, test, build, pg:test and `npm audit --omit=dev` results of this change.
