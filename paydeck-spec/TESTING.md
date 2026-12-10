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
- Payment request creation and completion.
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

Test desktop and mobile independently. Wallet Standard auto-discovery is preferred where supported but is not proof of compatibility. Mobile may require Mobile Wallet Adapter or documented deep-link behavior. Record actual versions/devices and outcomes.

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
- `tests/unit/settlement-verify.test.ts`: exact, 99.5% boundary, one unit below, overpayment, zero and invalid values, rounding, request zero tolerance, BigInt range, bps parsing.
- `tests/unit/rpc-fallback.test.ts`: fallback only on unreachable or non-2xx primary.
- `tests/integration/phase6-settlement.test.ts` (PGlite): `settle_payment` for invoices and requests, evidence record, TypeScript and SQL rule agreement, ambiguous execute reconciliation, missing transaction data, duplicate signature.
- `tests/unit/retry-policy.test.ts`: backoff values 30 to 3600 and cap, determinism, `bearerMatches` (constant time compare, disabled when unset or short).
- `tests/integration/reconcile-retries.test.ts` (PGlite): immediate success, tx not yet available, not finalized, temporary RPC failure, repeated attempts with exact backoff, simulated restart (new store and deps, state only in the database), scheduled recovery, opportunistic processing, bounded batch, duplicate concurrent scheduler runs, lease expiry, resolved payments excluded, permanent failure to Requires Review, exhaustion to Requires Review, attempt log access (service role only, append only), unauthorized and authorized endpoint calls.
- `tests/integration/invoice-drafts.test.ts` (PGlite): draft creation, rejection of other start states, drafts not payable (service and SQL), guest and payer see not found, publish validation and transition, settlement recomputed and expiry started at publish, no expiry while draft, normal expiry after publish, cancel from draft, RLS read isolation, no return to draft, upgrade over existing rows (migration applied on seeded data).
- `tests/integration/token-requests.test.ts` (PGlite, fake CoinGecko with a test clock): base unit and USDC conversion math, fiat default unchanged, token request creation (exact base units, CoinGecko symbol, no stored price), legacy USDC and USDC mint need no price, unsupported token with reasons, unknown token, CoinGecko down fails closed, precision and zero amounts, schema rules, database denomination constraint, order through the shared engine with Jupiter called only for the swap, price rise and drop at payment start, token ineligible after creation, stale price (usable window and beyond), decimals mismatch, expired request, no Jupiter call when CoinGecko is down, zero tolerance settlement (exact Paid, one unit short Underpaid terminal), no second payment while one is in flight.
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
- Request settlement after `expires_at` while the payment is in flight still marks the request Paid.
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
