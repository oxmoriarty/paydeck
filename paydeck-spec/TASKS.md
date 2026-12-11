# Task Tracker

This file is the live implementation tracker. Initial state is **Not started** for all tasks; update it as work is performed. Do not infer completion from this specification.

| Phase | Task | Owner | Status | Evidence / Notes |
|---|---|---|---|---|
| 0 | Repository and runtime readiness | Kiro | Completed | Next.js 16, React 19, TS 6, Tailwind 4, Vitest 5 scaffolded at repo root. Node 22.23.4, npm 11.4.2. `npm run typecheck && npm run lint && npm test && npm run build` pass. |
| 0 | CoinGecko agent tooling setup for Kiro | Kiro | Completed with limitation | MCP and Docs MCP configured in `.kiro/settings/mcp.json`, skill at `.kiro/skills/coingecko`. Both servers answered real lookups (see HANDOFF.md, 2026-12-10). Kiro's native MCP tool calls were not available in this sub-agent session, so the lookups used direct JSON-RPC to the same servers. |
| 0 | CoinGecko agent tooling setup for Antigravity | Antigravity | Not started | |
| 0 | CoinGecko agent tooling setup for Codex | Codex | Not started | |
| 0 | Verify CoinGecko plan/endpoints | Kiro + user | Blocked on user | No CoinGecko API key available. Keyless MCP price lookup worked for usd-coin in USD, NGN, EUR. Plan, onchain endpoints and rate limits are unverified (D-01). |
| 0 | Select free no-card RPC provider | Kiro + user | Blocked on user | Not selected. Public mainnet RPC answered getAccountInfo for dev only (D-02). |
| 0 | Verify Jupiter V2 schemas and limits | Kiro | Completed from docs, Mainnet behavior unverified | Docs read 2026-12-10 (URLs in HANDOFF.md). Conflicts and gaps listed there. One keyless quote-only `/order` call returned 200. D-04 receiver and ATA behavior still needs a low value Mainnet transaction. |
| 0 | Verify canonical USDC mint/program | Kiro | Completed | Mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v, owner program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA, 6 decimals. Sources and date in DECISIONS.md D-05. |
| 1 | Supabase foundation and migrations | Kiro | Completed (not applied to a live project) | `supabase/migrations/20261211000000_foundation.sql`. Applied and tested only against in process Postgres (PGlite). No Supabase project exists yet. |
| 1 | RLS and security tests | Kiro | Completed | `tests/integration/rls.test.ts` (36 tests: owner, unrelated user, guest, service role) and `db-functions.test.ts`. Run on PGlite with a Supabase auth shim, not on hosted Supabase. |
| 1 | Email/password and username auth | Kiro | Implemented, live flow unverified | Signup, login by email or username, reset, logout. Needs a Supabase project and Gmail SMTP to run end to end (D-09). |
| 1 | SIWS challenge and verification | Kiro | Implemented, wallet flow unverified | Server logic unit tested with test keypairs. Not tested with Phantom or Solflare. wallet-link purpose implemented in Phase 6 FEAT-006. |
| 1 | Five-step onboarding | Kiro | Implemented, live flow unverified | Account, verify email, username, account type, wallet. Not run against a live Supabase project or real wallet. |
| 2 | CoinGecko adapter and caching | Kiro | Implemented, live access unverified | Typed adapter, retries, TTL cache, freshness policy, FX (D-07). Tested with labelled fixtures only. No key, plan access unverified (D-01). |
| 2 | Token eligibility rules | Kiro | Implemented, route check added in Phase 3 | All rejection cases and boundaries tested. `POST /api/tokens/eligibility` now returns `eligible` using a Jupiter quote-only route check (503 if Jupiter is unavailable). List level screening without an amount still returns `pending_route`. Token selector UI at `/app/tokens`. |
| 2 | Token-2022 extension checks | Kiro | Implemented, tested on fixtures | Classic and metadata-only pass. Transfer fee, hook, confidential, non-transferable and unknown extensions rejected. Not run against live RPC. |
| 3 | Jupiter order/execute | Kiro | Implemented, tested with fixtures, Mainnet unverified | `src/lib/jupiter/`, `POST /api/payments/order` and `/execute`. Throttle, 429 backoff, no retry of ambiguous `/execute`. |
| 3 | Receiver and ATA handling | Kiro | Implemented, tested with fixtures, Mainnet unverified | Receiver is the server resolved verified wallet. ATA existence and rent read from RPC. Per router ATA creation behavior unverified (D-04). |
| 3 | Payment state machine/idempotency | Kiro | Implemented (migration `20261212000000_payments_phase3.sql`), not applied to hosted Supabase | SQL transition map and guards, CAS transitions, `claim_idempotency`, unique signature, atomic `settle_payment`. 21 DB tests and 30 service tests on PGlite. |
| 3 | Independent RPC verification | Kiro | Implemented, tested with fixtures, live RPC unverified | Finalized commitment only, amounts from on-chain balances. Reconcile endpoint and stale sweep route. No built in scheduler. |
| 3 | Phantom and Solflare Mainnet proof | Kiro + user | Blocked on user | Not performed. No Jupiter key, RPC provider or funded wallet. Procedure in HANDOFF.md. Phase 3 gate is NOT met. |
| 4 | Username payments | Kiro | Implemented, tested on PGlite with doubles, Mainnet unverified | `POST /api/recipients/resolve` (signed in, rate limited, uniform 404, expiring HMAC `recipientReference`, no wallet returned). `POST /api/payments/order` now takes exactly one of `recipientReference`, `invoiceReference`. All four Personal and Merchant combinations tested. `/app/pay`, `/app/activity`. (Payment Requests were removed in checkpoint 1.) |
| 4 | Receive QR and payment links | Kiro | Implemented | `/app/receive` shows a permanent QR and link to `/u/<username>` (username only, no wallet, no Solana Pay). The landing page does no account lookup. Invoice QR and link at `/app/invoices/<reference>` and `/i/<reference>`. |
| 4 | Merchant profiles and invoices | Kiro | Implemented, D-06 approved at 50 bps | `POST /api/invoices` (merchant only, NGN/USD/EUR, 15m/1h/24h, target and minimum computed server side), cancel, `POST /api/account/upgrade` (Personal to Merchant), `/app/invoices`, `/app/sales` dashboard, `/receipt/<reference>`. Tolerance default 50 bps (Phase 6), configurable via `INVOICE_SETTLEMENT_TOLERANCE_BPS`. See DECISIONS.md D-06. |
| 4 | Guest invoice checkout | Kiro | Implemented, wallet flow unverified | `GET /api/public/invoices/:reference` (safe projection), `POST /api/public/invoices/:reference/payment-order`, `/i/<reference>`. Guest execute, reconcile and read go through the existing payment routes, authorized by the unguessable payment reference plus payer wallet signature. Guests cannot use username payments or requests (tested). |
| 4 | Underpaid/overpaid/concurrency rules | Kiro | Implemented, tested on PGlite | Migration `20261213000000_phase4_invoices_requests.sql`. `record_submission` takes the invoice row lock and refuses a second attempt before anything is sent to Jupiter. Invoice moves open, processing, paid or underpaid. Failed attempt releases the invoice. Expiry never blocks reconciliation of a submitted payment. 34 Phase 4 tests plus the Phase 3 settle tests. Real parallel connections were not exercised (PGlite is single connection). |
| 5 | Full and partial refunds | Kiro | Implemented, tested with doubles, Mainnet unverified | Migration `20261214000000_phase5_refunds.sql`, `POST /api/refunds` and `POST /api/refunds/:reference/verify`, refund panel on the receipt. Server builds a USDC TransferChecked from the merchant wallet to the verified payer wallet. Limits enforced in SQL under a payment row lock. Verified only from a finalized transaction with exact amount, merchant signer and issued blockhash. 23 service and DB tests, 18 transaction builder and verifier tests. Never run with a real wallet. Needs a wallet with `solana:signAndSendTransaction`. Rent for a missing payer USDC account is paid by the merchant and not yet shown in the UI. |
| 5 | Landing page and mockups | Kiro | Implemented | `/` with nav, hero, payment review mockup, how it works, capabilities, invoice mockup, trust section, CTAs. Mockups reuse real components (status badge, card surface) with placeholder values and captions that say they are illustrative. No balances, customers, rates or token amounts. Not reviewed at real device sizes or with a screenshot tool. Phase 7 owns redesign. |
| 5 | Operational hardening | Kiro | Implemented, deployment not run | JSON logger with redaction (`src/lib/log.ts`), error, not found and loading screens, nonce based CSP in `src/proxy.ts`, `vercel.json` daily cron, sweep route covers payments and refunds, client insert grants on `invoices` and `refunds` revoked (RLS tests updated), root README, DEPLOYMENT.md notes. D-08 scheduling beyond daily needs the user. Not deployed anywhere. |
| 6 | Independent security/payment review | Antigravity | Not started | |
| 7 | UI redesign and responsive polish | Codex | Not started | |
| 8 | Final regression and release | Kiro + Antigravity | Not started | |

## Phase 6 remediation (Kiro)

| Task | Status | Notes |
|---|---|---|
| FEAT-001 Baseline and inspection | Completed | Gap report in HANDOFF.md, "Kiro, Phase 6 inspection". Baseline: typecheck, lint, 325 tests and build pass. |
| SOL tx-level verification with authorized-input cap | Completed (FEAT-002) | `tx-evidence.ts`, `verify-payment.ts`, tests in `tests/unit/tx-evidence.test.ts`. |
| Wallet replacement | Completed (FEAT-006) | Migration `20261219000000`, `replace_wallet`, `wallets_guard`, `/app/settings`, `tests/integration/wallet-replacement.test.ts`. No old wallet proof and no notification email yet. Verified on PGlite only. |
| Admin Review dashboard | Completed (FEAT-007) | Migration `20261220000000`, `src/lib/admin/review.ts`, `/admin/review`, `/api/admin/review/*`, `tests/integration/admin-review.test.ts`. Verified on PGlite and mocked routes only; no live Supabase session tested. |
| Draft invoices | Completed (FEAT-004) | Migration `20261217000000`, `publishInvoice`, `POST /api/invoices/:reference/publish`, draft option in the form, `tests/integration/invoice-drafts.test.ts`. Drafts are private, never payable, never expire. |
| 50 bps invoice tolerance | Completed (FEAT-002) | Default 50, validated 0 to 100, D-06 approved. |
| Refund wallet compatibility | Completed (FEAT-008) | `src/lib/wallet/refund-capability.ts`, refund panel, `tests/unit/refund-capability.test.ts`, matrix in AUTH_WALLET.md. No wallet tested. Sign only wallets refused (D-11). |
| Immediate and scheduled reconciliation with persisted retries | Completed (FEAT-003) | Migration `20261216000000`, `retry-policy.ts`, `runReconcileAttempt` in `service.ts`, `tests/integration/reconcile-retries.test.ts`. No external scheduler configured. |
| Config and live verification docs (FEAT-009) | Completed | `npm run config:check`, SUPABASE_RUNBOOK.md, MAINNET_ACCEPTANCE.md, final review in SECURITY.md, 20 item checklist in HANDOFF.md. All live, hosted Supabase, wallet and Mainnet checks remain blocked or untested. |

## Final hardening (Kiro, branch build-paydeck)

| Task | Status | Notes |
|---|---|---|
| FEAT-001 Baseline and Postgres probe | Completed | Real PostgreSQL 19 runnable through embedded npm binaries. |
| FEAT-002 Verified failed invoice release | Completed | Migration `20261222000000`, admin API and UI action. PGlite and real PostgreSQL tests. |
| FEAT-003 Wallet replacement (two signatures) and 48 hour recovery | Completed | Migration `20261223000000`. SMTP delivery untested. |
| FEAT-004 Admin API rate limiting | Completed | Migration `20261225000000`, fixed windows, fail closed. Limits in SECURITY.md. |
| FEAT-005 Jupiter fixtures and verifier fix | Completed | 9 public historical transactions plus synthetic coverage. Not Paydeck acceptance evidence. |
| FEAT-006 Real PostgreSQL concurrency suite | Completed | 37 tests, 2 races fixed in `20261226000000`. Local only. |
| FEAT-007 GitHub Actions reconcile workflow, docs, checklist | Completed locally | Workflow committed and linted. Never run on GitHub. User must add secrets (checklist D). |
| Remove Payment Requests, consolidate invoice and payment status model | Completed locally (checkpoint 1) | Migration `20261229000000_remove_payment_requests.sql`, `tests/unit/payment-requests-removed.test.ts`, `tests/integration/payment-requests-removal.test.ts`. Not run against live services. |
| Auth return destinations and guest invoice checkout (checkpoint 2) | Completed locally | `src/lib/auth/return-to.ts` used by proxy, login, signup, callback, onboarding and `requireAccount`. `/i/<reference>` offers Pay as guest and Login / Sign up. Guest order is a direct USDC transfer (`src/lib/payments/guest-invoice.ts`), broadcast through RPC and verified like any payment. Public routes are uniform and rate limited. Tests: `tests/unit/return-to.test.ts`, `tests/integration/guest-invoice.test.ts`. Wallets, devices and live RPC not verified. |
| Wallet portfolio, mint search and payment eligibility (checkpoint 3) | Completed locally | `src/lib/market/portfolio.ts`, `src/lib/market/config.ts`, `src/lib/solana/rpc-token-accounts.ts`, `GET /api/tokens`, `POST /api/tokens/search`, server balance and settlement recheck in order creation. Tests: `portfolio`, `payment-eligibility`, `rpc-token-accounts`, `provider-boundaries`. Live providers, browser UI and transfer fee tokens not verified. |
