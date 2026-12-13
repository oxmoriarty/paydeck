# Agent Handoff and Evidence Log


## Product identity

The application name is **Paydeck**. All agents must use this name consistently and preserve the approved brand and product requirements in the specification.

## Current project state

- Checkpoint 1 (2026-12-29, branch `product-model-consolidation`): standalone Payment Requests are removed from code, UI, routes, tests, docs and the database (migration `20261229000000_remove_payment_requests.sql`, apply by hand after `20261228000000`). The product has Normal Pay and Merchant Invoices only. Invoice and payment statuses and transitions are defined once in TypeScript and enforced by the database. Verified locally on PGlite and a real Postgres (`npm run pg:test`). Not verified: any live Supabase, Jupiter, CoinGecko, RPC or wallet. See D-18 and CHANGELOG 2026-12-29.

- This bundle is the approved specification baseline. The application was built on branch `build-paydeck` through Phase 5 (see `TASKS.md` and the Kiro sections below).
- No credentials, API plan, RPC provider, hosted Supabase project, or live integration exists. Nothing has run against a live provider.
- Phase 6 remediation (FEAT-001 to FEAT-009) is complete on this branch. Phases 7 and 8 are Not started in `TASKS.md`. Live, hosted Supabase, wallet and Mainnet checks remain untested (see the FEAT-009 checklist below).
- Do not claim a provider integration or wallet flow has passed until evidence is recorded here.

## Current unresolved gates

See `DECISIONS.md` D-01 through D-10. The most important are:
- CoinGecko actual plan and endpoint availability.
- Free no-card Solana RPC provider.
- Current Jupiter receiver/execute schema and Mainnet proof.
- (Resolved in Phase 6) Default invoice settlement tolerance is 50 bps with minimum rounded up.
- Wallet compatibility tests.
- Reconciliation scheduling under free-tier constraints.

## Agent handoff template

For each handoff, record:

### Agent and stage
- Agent:
- Stage:
- Date/time (UTC):
- Branch and commit:
- Repository:

### Completed
- Tasks:
- Files changed:
- Tests run:
- Test results:

### Provider/tooling evidence
- CoinGecko MCP:
- CoinGecko Docs MCP:
- CoinGecko Agent Skill:
- CoinGecko API plan/endpoints:
- Jupiter API:
- RPC provider:
- Wallets/devices tested:

### Issues and risks
- Open blockers:
- Security findings:
- Known limitations:
- Decisions required:

### Kiro, Phase 3 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 3. Branch `build-paydeck`, local commit, not pushed.

**Completed in code (all tested with fixtures and doubles, none on Mainnet):** Jupiter V2 `/order` and `/execute` adapter, receiver flow, quote and fee breakdown, ATA existence and rent lookup, payment state machine with idempotency (SQL functions plus guards), independent finalized RPC verification, reconciliation and recovery, Wallet Standard `solana:signTransaction` signing, pay UI at `/app/pay`, and eligibility that returns `eligible` from a Jupiter route check.

**NOT done: the Mainnet proof.** No Jupiter key, RPC provider, or funded wallet exists. No transaction was built for a real wallet, signed, executed, or verified on Mainnet. The Phase 3 gate ("successful controlled Mainnet payment verified independently end to end") is NOT met. Do not claim live payment support.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (221 tests), `npm run build`. All passed. Fixtures: `tests/fixtures/jupiter.ts` and `tests/fixtures/solana.ts` are labelled as hand built from documented shapes. The only real provider response used as a shape reference was one keyless quote-only `GET /order` (no taker, no transaction) on 2026-12-10.

**Jupiter docs verification (read 2026-12-10)**
- https://dev.jup.ag/docs/swap/order-and-execute.md (guide), https://developers.jup.ag/docs/api-reference/swap/order.md and https://developers.jup.ag/docs/api-reference/swap/execute.md (OpenAPI), https://developers.jup.ag/docs/portal/rate-limits.md. Base URL `https://api.jup.ag/swap/v2`.
- `/order` required query: `inputMint`, `outputMint`, `amount`, `taker` (without `taker` the response has `transaction: null`). `receiver` must differ from `taker`, is a wallet address, sends non-SOL output to the receiver's ATA and adds a create-ATA instruction if it is not initialised, and disables the Dflow and OKX routers (Metis and JupiterZ remain). `swapMode` supports only `ExactIn`. Response fields used: `requestId`, `router`, `inAmount`, `outAmount`, `otherAmountThreshold`, `slippageBps`, `priceImpact` (percentage points), `feeBps`, `feeMint`, `platformFee`, `signatureFeeLamports` and payer, `prioritizationFeeLamports` and payer, `rentFeeLamports` and payer, `transaction`, `transactionVersion`, `lastValidBlockHeight` (string), `expireAt` (RFQ), `errorCode`, `errorMessage`.
- `/execute` body: `signedTransaction` (base64), `requestId`, optional `lastValidBlockHeight`. Response: `status` Success or Failed, `signature`, `slot`, `code`, `error`, `totalInputAmount`, `totalOutputAmount`, `inputAmountResult`, `outputAmountResult`. 400 returns `{error, code}`.
- Limits: keyless 0.5 rps (30 per minute), free key 1 rps, 60 second sliding window, per organisation. `/execute` has its own bucket (keyless 20, free 50, paid 100 rps). 429 responses carry `x-ratelimit-reset` (unix seconds). The adapter honors it, with at most 2 retries.
- Observed keyless: `GET /order?inputMint=SOL&outputMint=USDC&amount=100000000` without a key or taker returned HTTP 200 with a quote (router `jupiterz`, `transaction: null`). Keyless orders with a taker and keyless `/execute` were NOT tested.

**Spec versus docs: conflicts and gaps (documented, not silently resolved)**
1. The guide examples always send `x-api-key` and throw if it is missing, while the rate-limit page lists a keyless tier. The adapter sends the key only when `JUPITER_API_KEY` is set and defaults the base URL to the documented one. Keyless behavior for taker orders and `/execute` is unverified.
2. JUPITER_INTEGRATION.md assumes the transaction signature is known when the payer signs. When the fee payer is not the taker (RFQ market maker pays fees, Jupiter gasless sponsorship, integrator `payer`), the payer's signature is not `signatures[0]`, so the transaction id exists only after Jupiter co-signs. Deviation: `transaction_signature` is nullable at submission, attached from the `/execute` response, or recovered on chain by matching the order blockhash against the payer's recent finalized transactions (`locateSignatureByBlockhash`, at most 10 lookups).
3. JupiterZ `errorCode` 2 means "Missing associated token account", while the `receiver` doc says an ATA creation instruction is added. Whether each router creates the recipient ATA is unverified. The adapter maps it to a user safe rejection (`recipient_ata_missing`) and shows rent from `getMinimumBalanceForRentExemption` (165 byte token account) or Jupiter's `rentFeeLamports`, whichever is larger. Verify per router on Mainnet.
4. `expireAt` format is not specified. It is parsed with `Date.parse`, and an unparseable value rejects the order. The effective expiry is the earlier of `expireAt` and `PAYMENT_ORDER_EXPIRY_SECONDS` (default 60, a Paydeck product cap, not a Jupiter lifetime). Chain truth is the order's blockhash via `isBlockhashValid`.
5. The docs say `platformFee.amount` exists, but the real quote-only response had only `feeBps` and `feeMint`. `amount` is optional in the schema.
6. `priceImpactPct` is deprecated. The adapter uses `priceImpact` (percentage points) as an absolute value against the 0.5% and 1% thresholds.
7. Transaction v1 needs `maxSupportedTransactionVersion=1`. The adapter does not request it and rejects v1.
8. Docs recommend partial signing because JupiterZ adds a market maker signature in `/execute`. Wallet Standard `solana:signTransaction` returning a partially signed two-signer transaction on Phantom and Solflare is unverified.

**Design decisions**
- Order binding: `/api/payments/execute` requires the signed transaction message bytes to equal the stored order message exactly, signed by the payer's stored wallet, with the stored `requestId`. This blocks client side substitution. Risk: if a wallet rewrites the message (for example by adding guard instructions), execution is refused and no funds move. If the Mainnet test shows this, relax only with a reviewed check, not by dropping it.
- Order validation before signing: input and output mints and amount equal the request, `swapMode` ExactIn, taker is a required signer, `outAmount` positive, threshold not above output, recipient's derived USDC ATA appears in the static account keys (fail closed if an ATA is only in a lookup table).
- Verification (`src/lib/solana/verify-payment.ts`): finalized commitment only, error free, payer signed, order blockhash matches, destination is the derived ATA of the server stored recipient with the configured USDC mint, owner and token program, received amount is post minus pre token balance, input spend is checked against the order. Jupiter's reported amounts are never used for settlement.
- Settlement is a single SQL function (`settle_payment`) with row locks. DB constraints make `confirmed` impossible without `verified`, `finalized_at`, a signature and a positive amount. Invoice `paid` or `underpaid` is only reachable through a confirmed verified payment. A second payment for a consumed invoice becomes `requires_review` with the verified transfer recorded.
- Ambiguous `/execute` outcomes (timeout, 5xx, malformed, Failed with a landing code) move to `confirming` and are reconciled from chain. Only pre-send rejection codes (-1, -2, -3, -1002, -1003, -2002, and HTTP 400) fail immediately. A payment becomes `failed` for "not landed" only after the order blockhash is invalid at finalized commitment and a repeat lookup still finds nothing.
- Status vocabulary: payments `initiated, awaiting_signature, submitted, confirming, confirmed, failed, expired, requires_review`; verification `unverified, verified, mismatch`; invoices `draft, open, processing, paid, underpaid, expired, cancelled`. Defined in migration `20261212000000_payments_phase3.sql`.
- Eligibility: `POST /api/tokens/eligibility` calls Jupiter quote-only after the CoinGecko and mint gates pass, and returns `eligible`, `eligible_with_warning` or `rejected`. If Jupiter is unavailable it returns 503 (fails closed). `GET /api/tokens` list screening still returns `pending_route` because no amount exists at list level. Jupiter supplies no market data anywhere.
- Throttling is per process (minimum 2 s between `/order` calls keyless, 1 s with a key). Serverless instances do not share it, so 429 handling is the real control. A shared limiter is future work.

**Reconciliation and scheduling**
- Client polling: the pay UI calls `POST /api/payments/:reference/reconcile` every 3 seconds for up to 3 minutes.
- Sweep: `POST /api/internal/payments/reconcile` with `Authorization: Bearer $RECONCILE_SECRET` (24+ characters) reconciles payments idle 30 s or more and expired unsigned orders (limit 25). There is NO built in scheduler. The operator must call it from an external scheduler (for example a free cron service or Vercel Cron if the plan allows). Until then, background processing does not exist and stale payments are only reconciled when a participant reconciles them. Do not describe it as automatic.

**Issues and risks**
- A client that broadcasts a signed transaction itself (not through `/execute`) is not tracked. The payment would be `expired` while funds moved.
- `payer` (integrator gasless) is not used. Automatic Jupiter sponsorship for low-SOL takers may still change the fee payer.
- PGlite serializes statements, so the concurrent settlement tests prove row lock logic and outcomes, not true parallel Postgres contention. Re-run `tests/integration/payments-db.test.ts` ideas against hosted Supabase.
- New migration is not applied to a live Supabase project.
- D-03 SDK choice is still open. `@solana/addresses` is used only to derive ATAs. Wallet matrix (five wallets, desktop and mobile) is untested.
- USDC input payments (a direct transfer) are rejected as unsupported. Jupiter cannot swap USDC to USDC.
- Refunds, invoices and guest checkout are Phase 4 and 5.

**User needed steps before the Mainnet proof**
1. Choose a no card RPC provider (D-02) and set `SOLANA_RPC_URL`. Set `SOLANA_USDC_MINT` and `SOLANA_USDC_TOKEN_PROGRAM` (values in `.env.example`). Optionally set `JUPITER_API_KEY` (free key at https://portal.jup.ag if available without a card), `PAYMENT_ORDER_EXPIRY_SECONDS`, and `RECONCILE_SECRET`.
2. Apply `supabase/migrations/20261212000000_payments_phase3.sql` after the foundation migration. Provide the CoinGecko key (D-01) so the market gate can pass.
3. Create two test accounts, each with its own verified wallet (Phantom for one run, Solflare for another run). Fund the payer with about 0.05 SOL and a small amount of a Phase 2 eligible token (or SOL itself as the input token). Use an amount under 1 USD.
4. Run the Mainnet test procedure below and record it under "Mainnet evidence record".

**Mainnet test procedure (pending user action, run once per wallet type, desktop first)**
1. Sign in as the payer, open `/app/pay`, find the recipient username, enter an amount worth under 1 USD in the Amount box, then tap the token pill (USDC by default) and choose SOL (or an eligible token) in the modal. Press "Review payment" (no wallet is asked for yet).
2. Before signing, record: expected USDC, minimum after slippage, price impact, fee, route, whether the recipient USDC account exists, and the SOL cost shown. Check the recipient ATA on a block explorer first so the "exists" or "new, rent" label can be compared.
3. Press "Send" and approve in the wallet (it must be the payer's verified wallet). Record whether the wallet accepted the transaction unchanged (the server refuses it with `order_binding` if the wallet rewrote the message).
4. Watch the status move to `confirming` and then `confirmed`. The UI must show "confirmed" only after finalization.
5. Independently on a block explorer, confirm: signature, finalized, USDC received by the recipient's ATA, amount, payer SOL and token change, and whether an ATA was created and who paid its rent. Compare with the Paydeck-reported received amount (it must equal the on-chain post minus pre balance).
6. Repeat once with a recipient who has no USDC ATA (ATA creation and rent behavior), once for an RFQ route if the router is `jupiterz` (co-signed transaction, signature recovery), and once where you let the quote expire before signing (expect `order_expired`).
7. Negative checks: submit the same request twice quickly (one transaction only), reload during `confirming` (status survives), disconnect the network after signing and press "Check status" (no second payment is possible).
8. Record everything under the Mainnet evidence record. Any divergence between Paydeck's verified amount and the explorer is a release blocker.

### Next checkpoint
- Exact next task: Phase 4 (username payments and requests, QR, invoices, guest checkout), after the Mainnet proof or with the proof explicitly deferred by the user.
- Preconditions: Mainnet proof recorded for Phantom and Solflare, D-02, D-01, D-06 decisions.
- Stop conditions: any Paydeck versus explorer amount mismatch, a wallet rejecting the unchanged order transaction, Jupiter receiver flow not behaving as documented.

### Kiro, Phase 2 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 2. Branch `build-paydeck`, local commit, not pushed.

**Completed:** CoinGecko adapter, caching and freshness, token discovery and mint mapping, eligibility rules, Token-2022 inspection, NGN/USD/EUR conversion (D-07), `GET /api/tokens`, `POST /api/tokens/eligibility`, token selector at `/app/tokens`.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (115 tests), `npm run build`. All passed. Market tests use fixtures in `tests/fixtures/market.ts`, labelled as hand written from documented shapes, not real data.

**Provider and tooling evidence**
- Official docs fetched directly from `docs.coingecko.com` (`.md` pages, endpoint overviews for Demo and paid, endpoint pages for top pools by token, top pools by network, onchain simple price, token data, token info, exchange rates, errors and rate limits) on 2026-12-10. Native MCP tools were not available in this session. `.kiro/skills/coingecko/SKILL.md` was read and followed (docs only from `docs.coingecko.com`, key only in headers to `api.coingecko.com` or `pro-api.coingecko.com`).
- No CoinGecko call was made with a key. No live CoinGecko or RPC call was made by the Phase 2 code. D-01 stays unverified.

**Gate status:** "actual plan access documented" is NOT met. It needs the user's key.

**Issues and risks**
- Cache cadences were not readable in the fetched docs. TTLs are conservative choices, see D-01.
- Free-plan limits: 30 addresses per onchain price call and 100 calls per minute (Demo). A list view costs 1 CoinGecko call and 1 RPC call per 2 minutes. Each eligibility check costs 1 CoinGecko call and 1 RPC call.
- First page of top Solana pools is a thin discovery set and includes pool tokens that will mostly be rejected. Product may want a curated allowlist on top of CoinGecko checks. Not in spec.
- Mint inspection uses RPC `jsonParsed` output (`getMultipleAccounts`, finalized) instead of a Solana SDK. Policy says "maintained library". Re-check when D-03 picks the SDK. RPC URL is required (`SOLANA_RPC_URL`), D-02 open.
- Cache is per serverless instance memory. Fine for correctness (payment checks always refetch), weaker for rate limits. Consider shared caching later.
- Snapshot rows are written only from the eligibility endpoint and only when price, liquidity and volume are all present.
- Spec gaps: no rule for last-trade age, no rule for which Solana tokens to discover, no defined cadence, `/api/tokens/eligibility` contract fields are not specified beyond "mint and intended amount".

**User needed steps:** provide `COINGECKO_API_KEY` and `COINGECKO_API_BASE_URL`, set `SOLANA_RPC_URL`, run one live smoke test of `/api/tokens`.

### Next checkpoint
- Exact next task:
- Preconditions:
- Expected tests:
- Stop conditions:

## Mainnet evidence record

For each controlled test, record:
- date/time,
- wallet type and version (no private data),
- input mint,
- input amount,
- expected USDC recipient,
- output amount,
- transaction signature,
- finalized status,
- backend verification result,
- invoice state,
- ATA creation/rent behavior,
- issues.

Do not include seed phrases, private keys, SMTP credentials, API keys, session tokens, or unnecessary personal information.

**Status (2026-12-10): no Mainnet evidence exists.** The Phase 3 controlled payment with Phantom and with Solflare is a pending user action. The exact procedure is in the Phase 3 handoff entry ("Mainnet test procedure").

## Change coordination

- Before starting, inspect current branch and commits.
- Commit locally after each successful task.
- Stop on failure.
- Push to `main` only after phase-wide verification.
- Record commit hashes and verification evidence.
- If another agent has changed the same area, reconcile before editing.

## Phase 6 FEAT-008 refund wallet compatibility (2026-12-10 UTC)

- Added `src/lib/wallet/refund-capability.ts`. Refunds need `solana:signAndSendTransaction`. Sign only wallets are refused with an actionable error. No server relay, no custody, no substitution of another wallet. The refund panel lists wallets that can sign, disables unsupported ones with a reason, checks the connected account equals the bound merchant wallet before signing, and maps wallet rejections.
- Vendor documentation research for Phantom, Solflare, Jupiter Wallet, Backpack and Trust Wallet is in the `AUTH_WALLET.md` matrix. Every wallet is Not tested. Solflare, Backpack, Jupiter Wallet and Trust Wallet Wallet Standard feature lists were not confirmed from the docs fetched.
- Open: real wallet runs (owner), a client side broadcast path for sign only wallets (would need a public RPC decision and a new D-item).

## Handoff log

### Kiro, Phase 0 and Phase 1 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 0 and Phase 1.
- Branch: `build-paydeck`. Repository: oxmoriarty/paydeck. Commit hash: see `git log` (local commit, not pushed).

**Completed:** repository scaffold, Supabase migration with RLS, email/password and username auth, SIWS challenge and verify, five step onboarding, audit events, rate limiting, tests.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (69 tests: RLS, DB functions, SIWS, rate limit, schemas, username), `npm run build`. All passed.

**Provider and tooling evidence**
- CoinGecko MCP (`https://mcp.api.coingecko.com/mcp`, configured in `.kiro/settings/mcp.json`): reachable on 2026-12-10. `initialize` returned server `coingecko_coingecko_typescript_api` 8.3.1 with tools `search_docs` and `execute`. A live `execute` call `client.simple.price.get({ids:"usd-coin", vs_currencies:"usd,ngn,eur"})` returned usd 0.999823, ngn 1365.01, eur 0.920074. Limitation: Kiro native MCP tool calls were not available in this sub-agent session, so calls were made as direct JSON-RPC (Streamable HTTP) to the same server. No API key was used.
- CoinGecko Docs MCP (`https://docs.coingecko.com/mcp`): reachable. Tool `search_coingecko_api` returned the Onchain Price reference page (https://docs.coingecko.com/reference/onchain-price-overview), which carries a plan badge (Analyst+ and above for that endpoint family per the page header). Plan access for each endpoint must be read again before Phase 2.
- CoinGecko Agent Skill: present at `.kiro/skills/coingecko/SKILL.md` (read, front matter and guidance only). It tells agents to read live docs for every request.
- CoinGecko API plan and endpoints: unverified. No key. Gate D-01.
- Jupiter API: not touched (Phase 3).
- RPC provider: none selected (D-02). The public mainnet RPC was used once for the USDC mint check.
- Wallets and devices tested: none. Wallet Standard code paths are written but untested against Phantom or Solflare.
- USDC mint and program: verified, see DECISIONS.md D-05.

**Issues and risks**
- No Supabase project exists, so Auth, SMTP, and the session cookie flows are untested live. RLS and SQL functions were tested on PGlite with a shim for `auth.users` and `auth.uid()`. Re-run the same migration and equivalent checks on a real Supabase project before release.
- Wallet login creates a session by `admin.generateLink({type:"magiclink"})` then server side `verifyOtp` with the hashed token. This is unverified against a live project. Check it first once Supabase is available.
- `username-login` runs a dummy sign in for unknown usernames to match timing. This spends Supabase Auth rate limit and should be reviewed.
- Rate limit store is Postgres backed (`consume_rate_limit`). The in memory store is used only when `NODE_ENV` is not production and no service role key is set.
- `wallet-link` (wallet replacement) was not implemented in Phase 1 and is added in Phase 6 FEAT-006.
- Payment statuses, invoice statuses, and the payment state transition map are not defined in the spec and are plain text columns. Defined in Phase 3 and 4.
- CSP allows inline scripts (Next.js inline bootstrap). Tighten with nonces during hardening.

**Decisions required from the user:** D-01 (CoinGecko key and plan), D-02 (RPC provider), D-06 (invoice tolerance), D-09 (Gmail SMTP), D-10.

**User needed steps before live use**
1. Create a Supabase project, apply `supabase/migrations/*.sql`, set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN`, `SIWS_URI`, `RATE_LIMIT_SECRET` (at least 16 random characters) in `.env.local` and Vercel.
2. In Supabase Auth settings add `<app url>/auth/callback` to the redirect allow list, enable email confirmation, and configure custom SMTP (Gmail).
3. Test signup, verify, login, reset, and wallet link with Phantom and Solflare.
4. Provide a CoinGecko API key to start Phase 2.

### Next checkpoint
- Exact next task: Phase 3, Jupiter `/order` and `/execute` adapters, route check feeding `evaluateEligibility({route})`.
- Preconditions: D-04 verification, Jupiter key, and (for live use) D-01 CoinGecko key confirmed.
- Expected tests: order/execute schemas, receiver flow, state machine, RPC verification.
- Stop conditions: Jupiter receiver flow not verifiable.


### Kiro, Phase 4 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 4. Branch `build-paydeck`, local commit, not pushed.

**Completed in code (PGlite integration tests and labelled doubles, none on Mainnet or hosted Supabase):** username recipient resolution with expiring references, Personal/Merchant payment combinations, permanent receive QR and link (`/u/<username>`), merchant profile upgrade, invoices in NGN/USD/EUR with server computed integer target and minimum, invoice links and QR (`/i/<reference>`), guest checkout for merchant invoices only, one attempt locking at submission, Paid/Underpaid/overpaid settlement, merchant sales dashboard (`/app/sales`), receipts (`/receipt/<reference>`), activity (`/app/activity`).

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (277 tests), `npm run build`. All passed. New: `tests/integration/phase4.test.ts` (34), `tests/unit/invoices-settlement.test.ts` (22). Fixtures are labelled. FX rates in tests are fixtures, not market data.

**Concurrency design:** `record_submission` locks the payment row, then the invoice row, and refuses with `blocked` when the invoice is not open, expired, or already has an in flight or confirmed payment. The refused payment goes to `failed` (`order_blocked`) and nothing is sent to Jupiter. Triggers move the invoice open to processing on submission and back to open (or expired) if the only in flight payment fails. `settle_payment` (Phase 3) remains the second line of defense: a verified transfer that cannot be attached goes to `requires_review`. PGlite runs one connection, so truly parallel transactions were not exercised. Re-test with parallel connections on hosted Postgres.

**NOT verified:** any live payment, guest wallet flow in Phantom or Solflare, hosted Supabase RLS, CoinGecko live rates, QR scanning on devices.

**Decisions required from the user**
- **D-06 invoice tolerance** is approved at 50 bps in Phase 6 (see DECISIONS.md). Underpaid is terminal, with no top-up and no automatic refund.
- D-11 lists the Phase 4 choices the spec did not fix. Please confirm or correct.

**Known gaps and risks**
- Clients can still insert an `invoices` row directly under the Phase 1 RLS policy (`invoices_insert_own`) with their own target and minimum. It only affects that merchant, but the supported path is `POST /api/invoices`. Recommend revoking the insert grant in Phase 5 hardening and updating the RLS tests.
- Merchant initiated refunds are Phase 5. The receipt page states that a refund is a separate payment but no refund flow exists yet.
- The stale invoice sweep is lazy (invoices and requests expire when read). `list_reconcilable_payments` still drives payment reconciliation. No scheduler exists (D-08).
- `currency` in the order request body from API_CONTRACTS.md is not used. The fiat amount is derived from the invoice on the server.
- Draft invoices are not implemented (D-11).
- Wallet link (wallet replacement) is still not implemented.

### Next checkpoint
- Exact next task: Phase 5, refunds (full and partial, new USDC transfer signed by the merchant), refund verification, operational hardening.
- Preconditions: Phase 3 and 4 gates still need live Mainnet proof and a Supabase project, which need the user.
- Expected tests: refund limits, refund verification, recipient is the verified payer wallet.
- Stop conditions: refund transaction builder cannot be verified without a funded wallet.

### Kiro, Phase 5 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 5. Branch `build-paydeck`, local commit, not pushed.

**Completed in code (tests use labelled doubles and PGlite, none on Mainnet or hosted Supabase):**
- Refunds: full and partial, `POST /api/refunds`, `POST /api/refunds/:reference/verify`, SQL functions with limits under a payment row lock, refund transaction builder (`TransferChecked`, optional idempotent ATA creation), finalized transfer verification, refund panel and list on the receipt, sweep coverage. Details and choices in DECISIONS.md D-12.
- Landing page with illustrative mockups, error, not found and loading screens, `StatusBadge`.
- Structured redacted logging, nonce based CSP, `vercel.json` daily cron, sweep with `CRON_SECRET`.
- Revoked client insert on `invoices` and `refunds`, RLS tests updated.
- Root `README.md`, DEPLOYMENT.md Phase 5 notes.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (325 tests, 20 files), `npm run build`. All passed. A production `next start` run confirmed the CSP nonce in the header matches every script tag on `/login`.

**Unverified gates (every one still needs the user)**

| Gate | State | What is needed |
|---|---|---|
| D-01 CoinGecko plan | Unverified. No key. Keyless MCP price lookup only. | Key, set `COINGECKO_API_KEY` and `COINGECKO_API_BASE_URL`, one live call per endpoint (token pools, token data, `exchange_rates`), record plan and limits. |
| D-02 RPC provider | Not chosen. Public RPC answered a dev query only. | Pick a free no card provider, confirm finalized `getTransaction`, `getSignaturesForAddress`, `getSignatureStatuses` with history and `getLatestBlockhash`, record limits. `SOLANA_RPC_FALLBACK_URL` is used for RPC reads only (Phase 6). |
| D-03 Wallet compatibility | Not tested. | Phantom and Solflare on desktop and mobile: connect, sign message, `solana:signTransaction` for payments, `solana:signAndSendTransaction` for refunds. The other three target wallets are untested and not release blocking. |
| D-04 Jupiter receiver and Mainnet proof | Docs verified, no Mainnet transaction. | Low value payment to a wallet without a USDC account, then with one. Confirm which routers create the ATA. Confirm co-signed transaction signing in both wallets and keyless taker orders. |
| D-06 Invoice tolerance | Approved: 50 bps default (Phase 6). | Optionally set `INVOICE_SETTLEMENT_TOLERANCE_BPS` (integer 0 to 100). Apply the new migration `20261215000000`. |
| D-08 Reconciliation | Persisted immediate and backup reconciliation implemented (Phase 6, apply migration `20261216000000`). No external scheduler running. | Create a cron-job.org job or a GitHub Actions schedule (DEPLOYMENT.md, sources checked 2026-12-10) calling the reconcile route with `RECONCILE_SECRET`. Live behavior on Mainnet and under real parallel scheduler runs is untested (PGlite is single connection). Choose a scheduler (DEPLOYMENT.md). Vercel Hobby cron is daily at best. Set `RECONCILE_SECRET` and `CRON_SECRET`. |
| D-09 Gmail SMTP | Not configured. | Configure in Supabase Auth, send and receive verification and reset emails, record sending limits. |
| D-10 Production terms | Not reviewed. | Check Vercel Hobby and Supabase Free terms for the intended use. |
| Refund on Mainnet | Not performed. | After a confirmed payment, refund part and then the rest from the receipt. Check explorer amounts, that the receipt shows Refunded, and that the refundable amount drops. Also test a refund to a payer with no USDC account (merchant pays rent) and a rejected signature. |
| Hosted Supabase RLS | Not tested. | Apply migrations, repeat the RLS checks as real users, and check that `create_refund` and other functions are not callable with the anon or user key. |
| Parallel transactions | Not tested (PGlite is single connection). | Fire concurrent refunds for one payment and concurrent submissions for one invoice on hosted Postgres. Only the first may succeed within the limit. |
| CSP in a browser | Header and nonce verified with curl only. | Load the app in Chrome with Phantom installed and check the console for CSP violations. |
| Landing page visuals | Not screenshot reviewed. | Check at 360, 768 and 1280 widths. |

**Exact user steps, in order**
1. Create Supabase project. Apply every file in `supabase/migrations` in filename order. Record the project URL, anon key, service role key.
2. Configure Gmail SMTP and Auth URLs (site URL, redirect `/auth/callback`). Send a test email (D-09).
3. Get a CoinGecko key (D-01) and an RPC URL (D-02). A Jupiter key is optional.
4. Create the Vercel project. Set every variable in `.env.example`. Use one random value (at least 24 letters and numbers) for both `RECONCILE_SECRET` and `CRON_SECRET`. Set `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN` and `SIWS_URI` to the exact origin. Deploy.
5. Run the smoke test in DEPLOYMENT.md.
6. Run the wallet matrix (D-03) and the Mainnet payment and refund proofs (D-04, refund row above) with a small amount you can lose.
7. Decide D-06 and D-12 items, then update DECISIONS.md.

**Known gaps and risks**
- A refund broadcast depends on the wallet. Wallets without `solana:signAndSendTransaction` cannot refund, and the UI lists only wallets that have the feature. If Phantom or Solflare lack it in your tested versions, a server relay would be needed. That conflicts with the "RPC only for inspection and verification" rule, so it needs a decision.
- The refund API returns `accountCreationLamports` (rent the merchant pays when the payer has no USDC account) but the refund panel does not show it before signing. The wallet shows the SOL cost when it simulates.
- The merchant's wallet on the original payment is the signer. Wallet replacement is still not implemented, so if a merchant could change wallets later, refunds from the old wallet would still be required. Not reachable today.
- `Requires review` for payments and refunds has no admin or resolution screen. It is resolved by reading the chain by hand.
- The daily Hobby cron is the only built in scheduler. Frequent sweeps need your choice (D-08).
- `SOLANA_RPC_FALLBACK_URL` is documented but not used. There is a single RPC client.
- CSP: `style-src` keeps `unsafe-inline`. Every page renders per request, so there is no static caching of the landing page.
- Audit events record refund creation and terminal states with the refund reference only. Repeated verify calls on a terminal refund add repeated `refund_state` audit rows.
- Draft invoices, wallet replacement, request `currency` field and the other Phase 4 gaps remain as listed in the Phase 4 section.
- The landing page has no legal or support links because none exist yet.

**Spec gaps found**
- API_CONTRACTS.md gives no request or response bodies for refunds. The contract here is `{paymentReference, amount | full}` and `{signature?}`, described in D-12.
- PAYMENT_FLOWS.md says refunds are limited by "completed" refunds but does not say how in flight refunds count. D-12 reserves in flight amounts so concurrent refunds cannot exceed the limit.
- The spec does not say how a refund transaction is broadcast, who pays the payer's missing USDC account rent, or whether a refund reopens or changes an invoice. See D-12.
- DATABASE.md `refunds` has no reference, blockhash or failure columns. The Phase 5 migration adds them.
- UI_UX_SPECIFICATION.md says "Refund: merchant selects original payment". The refund starts from the receipt page of the payment, and there is no separate payment picker.
- DEPLOYMENT.md lists `APP_ENCRYPTION_SECRET`. No code uses it, so it is not in `.env.example`.

### Next checkpoint
- Exact next task: Phase 6, independent verification by Antigravity. Start with the refund SQL functions, `verify-refund.ts` and the nonce CSP.
- Preconditions: user steps above for any live check. Without them, review is limited to code, migrations and the fixture tests.
- Stop conditions: any critical or high finding on payment or refund verification.

### Kiro, Phase 6 inspection (2026-12-15 UTC)

Branch `build-paydeck` (PR #1, not pushed). Baseline before any Phase 6 change: `npm run typecheck`, `npm run lint`, `npm test` (20 files, 325 tests) and `npm run build` all pass. Tests run on PGlite. No live credentials exist, so no live check was possible.

**Known defects (confirmed by reading the code)**
1. SOL verification is incomplete. `analyzeFinalizedTransaction` in `src/lib/solana/verify-payment.ts` only checks that the payer's lamport balance dropped. It computes no input amount and does not cap it against the authorized input, so `inputSpentBaseUnits` is `null` for SOL and a larger than authorized spend is accepted. Lamport change also includes the network fee and ATA rent.
2. Settlement minimum is applied to invoices only. `settle_payment` and the Phase 4 migration enforce `minimum_settlement_usdc_base_units` on invoices. (Historical: the consolidation removed standalone Payment Requests, see D-18.)
3. Statuses are plain `text` columns (`payment_status`, `verification_status`, invoice and refund `status`) with no check constraint or enum. Allowed values live only in the SQL transition map and in TypeScript.
4. API_CONTRACTS.md has no request or response bodies for `POST /api/refunds`, `POST /api/refunds/:reference/verify` or the token eligibility response. The real contracts are in D-12 and the route code.
5. `SOLANA_RPC_FALLBACK_URL` is in `.env.example` and DEPLOYMENT.md but is not read by `src/lib/env.ts` or `src/lib/solana/rpc.ts`.
6. Wallet replacement is not implemented. `src/app/api/wallet/challenge/route.ts` and `verify/route.ts` return 501 for the wallet-link purpose.
7. There is no admin review screen for payments or refunds in `Requires review`.
8. The only scheduler is the daily `vercel.json` cron (`0 4 * * *`). Reconciliation after submit is not immediate and retries are not persisted.
9. Draft invoices do not exist.
10. Invoice tolerance defaults to 0 bps (`INVOICE_SETTLEMENT_TOLERANCE_BPS`), not the intended 50 bps.
11. Refund wallet compatibility: refunds need `solana:signAndSendTransaction`, and the UI does not show the rent cost for a missing payer USDC account.

**FEAT-002 resolution (Kiro, 2026-12-15 UTC): defects 1, 2, 5 and 10 are fixed.**
- Defect 1: `src/lib/solana/tx-evidence.ts` computes the swap input from the finalized transaction (fee, recipient ATA rent, system program debits and inner instructions, token balances) and `verify-payment.ts` rejects an input above the order's authorized amount. Unexplained or unrelated debits are a mismatch. Missing fee, instructions or inner instructions, or an unparsed system instruction, is `insufficient_evidence` and goes to Requires Review, never Paid. SPL input gets the same checks (no other token leaving the payer, no SOL debit beyond fee and permitted rent).
- Defect 2: migration `20261215000000_phase6_settlement_verification.sql` extends `settle_payment`. The minimum is stored on the payment at order time (`required_*`, server derived) and compared with the measured on-chain USDC. An invoice payment below it becomes `underpaid`.
- Defect 5: `SOLANA_RPC_FALLBACK_URL` is wired for RPC reads only.
- Defect 10: default 50 bps, validated 0 to 100.
- Limits: a Jito tip or any other payer SOL transfer to an unrelated account is treated as a mismatch (Requires Review), which may need an operator decision on first Mainnet runs. Evidence parsing is verified only against hand built jsonParsed fixtures, not live Mainnet transactions. The fee payer is taken as the first account key; co-signers are not restricted because RFQ routers add their own signers.


**FEAT-004 resolution (Kiro, 2026-12-17 UTC): defect 9 (drafts) is fixed.** Migration `20261217000000_phase6_invoice_drafts.sql`, `publishInvoice` in `src/lib/invoices/service.ts`, `POST /api/invoices/:reference/publish`, UI Save as draft and Publish. Decisions: a draft computes indicative settlement values at save time (rates must be available) and recomputes them at publish; the expiry window starts at publish; drafts never expire; guests see a draft as not found; publish requires a linked wallet. No draft editing (cancel and recreate). Verified on PGlite only.

**FEAT-006 resolution (Kiro, 2026-12-19 UTC): defect 6 (wallet replacement) is fixed.** Migration `20261219000000_phase6_wallet_replacement.sql`, routes `wallet/challenge` and `wallet/verify`, `src/server/repositories/wallets.ts`, `/app/settings`. Decisions: the `wallets` row serves as both connected and settlement wallet, so one update changes both; `replace_wallet` consumes the challenge itself so a failure never spends it; the guard trigger also blocks service role address edits outside the function (deletes stay allowed so account cascade works). Historical payment, refund and invoice snapshots are untouched. Limits: no old wallet proof, no security notification email (no SMTP), no HTTP level route test for unauthenticated or unverified callers, in flight payments keep the old snapshot, refunds of old payments still need the old wallet. Verified on PGlite only; no live wallet signature was tested.

**Additional findings**
- Repeated verify calls on a terminal refund add repeated `refund_state` audit rows.
- Statuses and transitions are not documented in one place for the request and refund tables.
- Phase 6 independent review rows in TASKS.md were unstarted; a Phase 6 remediation section is added there.

**FEAT-007 resolution (Kiro, 2026-12-20 UTC): Admin Review dashboard added.** Migration `20261220000000_phase6_admin_review.sql`, `src/lib/admin/review.ts`, `src/server/admin/index.ts`, routes `/api/admin/review*`, pages `/admin/review*`. Decisions are in DECISIONS.md D-13. To create an admin, insert the Supabase auth user id into `admin_users` with the service role (no UI). Verified successful and Verified failed run the shared verification (`runReconcileAttempt` with source `manual`), so they cannot mark Paid on their own. Limits: verified on PGlite and mocked routes only (no live Supabase session, RPC or Mainnet), no admin rate limit, no second factor beyond Supabase Auth, the page UI was typechecked and built but not viewed in a browser, no way to list or revoke admins from the app. A payment can receive repeated decisions while it stays in Requires Review.

### Kiro, Phase 6 FEAT-009 final verification and acceptance checklist (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Branch `build-paydeck`, local commit, not pushed. Nothing was run against a live provider, a hosted Supabase project, a wallet or Mainnet.
- Added: `npm run config:check`, SUPABASE_RUNBOOK.md, MAINNET_ACCEPTANCE.md, final lifecycle review in SECURITY.md (no code defect found), D-14.
- Real verification results: `npm run typecheck` pass, `npm run lint` pass, `npm test` 33 files and 498 tests pass, `npm run build` pass. `npm run config:check` exits 1 because all required values are empty (the recorded BLOCKED state).
- Doc hygiene: no committed secrets found (pattern scan of tracked files, `.env.local` untracked and ignored). No em dashes in new content. Six baseline specification files (AGENTS, CHANGELOG older entries, COINGECKO_AI_TOOLING, DECISIONS D-01 to D-11 headings, IMPLEMENTATION_PLAN, README) already contained em dashes in headings before Phase 6 and were left unchanged to avoid rewriting the approved baseline.

#### Live check status (BLOCKED, exact missing variables)

| Live check | Status | Missing |
|---|---|---|
| CoinGecko (key, plan, endpoints) | Blocked by missing credentials or infrastructure | `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL` |
| Jupiter order and execute | Blocked by missing credentials or infrastructure | A funded wallet and an RPC. `JUPITER_API_KEY` and `JUPITER_API_BASE_URL` are optional (keyless tier) and unset |
| Solana RPC primary and fallback | Blocked by missing credentials or infrastructure | `SOLANA_RPC_URL` (`SOLANA_RPC_FALLBACK_URL` optional) |
| Hosted Supabase (migrations, RLS, auth) | Blocked by missing credentials or infrastructure | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| Gmail SMTP | Blocked by missing credentials or infrastructure | Gmail app password entered in the Supabase dashboard (not an app variable) |
| Reconcile endpoint on a deployment | Blocked by missing credentials or infrastructure | `RECONCILE_SECRET` (and `CRON_SECRET` for Vercel Cron), a deployment |
| App origin and SIWS | Blocked by missing credentials or infrastructure | `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN`, `SIWS_URI`, `RATE_LIMIT_SECRET` |
| USDC settings | Blocked by missing credentials or infrastructure | `SOLANA_USDC_MINT`, `SOLANA_USDC_TOKEN_PROGRAM` (defaults exist in `.env.example` but `.env.local` is empty) |

#### Phase acceptance checklist (20 items)

Allowed statuses: Completed and tested / Implemented but external testing pending / Blocked by missing credentials or infrastructure / Not implemented. "Completed and tested" here means unit and PGlite integration tests pass and no external system is needed to support the claim. It never means live or Mainnet tested.

| # | Item | Status | Notes |
|---|---|---|---|
| 1 | SOL verification fixed | Implemented but external testing pending | Input computed from on-chain evidence (`tx-evidence.ts`). Tested on hand built fixtures only, never on a real Mainnet transaction |
| 2 | SOL input cap enforced | Completed and tested | Order's authorized input is the cap. Unit and PGlite tests. Real transaction shapes (Jito tips and similar) may need an operator decision |
| 3 | SPL verification validated | Implemented but external testing pending | Fixtures only, no real SPL swap checked |
| 4 | Invoice settlement verification | Completed and tested | `settle_payment`, tolerance from `INVOICE_SETTLEMENT_TOLERANCE_BPS`, `underpaid` status. PGlite only |
| 5 | Wallet replacement | Implemented but external testing pending | PGlite with real ed25519 test keys. No hosted Supabase session, no real wallet signature, no HTTP level test of unauthenticated routes |
| 6 | Admin Review dashboard | Implemented but external testing pending | PGlite and mocked routes. UI never viewed in a browser |
| 7 | Admin authorization and audit trail tested | Completed and tested | PGlite and route unit tests (non admin 404, append only audit). Hosted RLS not tested |
| 8 | Draft invoice | Completed and tested | PGlite |
| 9 | Non-USDC requests | Implemented but external testing pending | Fake CoinGecko only. Needs live CoinGecko and a real swap |
| 10 | Tolerance 50 bps | Completed and tested | Default 50, validated 0 to 100, boundary tests |
| 11 | Refund signing compatibility for five wallets | Blocked by missing credentials or infrastructure | Capability detection tested. Phantom, Solflare, Jupiter Wallet, Backpack and Trust Wallet are all untested |
| 12 | Immediate reconciliation primary | Implemented but external testing pending | `runReconcileAttempt(..., "immediate")` after execute. PGlite and fakes only |
| 13 | Persisted retries | Completed and tested | Backoff, lease, exhaustion, restart simulation on PGlite. True parallel connections not exercised |
| 14 | Scheduled reconciliation backup | Implemented but external testing pending | Route works in tests. Only the daily Vercel cron exists. No frequent external scheduler is configured (D-08) |
| 15 | Vercel Hobby limits respected | Implemented but external testing pending | One daily cron, bounded work per call, no long running functions. Never deployed, limits taken from documentation checked 2026-12-10 |
| 16 | Reconciliation endpoint secured | Completed and tested | Constant time bearer compare, 403 without a secret of at least 24 characters. Tested against route handlers, not a deployment |
| 17 | External configuration validated | Blocked by missing credentials or infrastructure | The validator and check exist and are unit tested. No real configuration exists to validate |
| 18 | Automated tests and build pass | Completed and tested | typecheck, lint, 498 tests, build all pass (see above) |
| 19 | Documentation updated | Completed and tested | TASKS, HANDOFF, DECISIONS, CHANGELOG, TESTING, PAYMENT_FLOWS, DATABASE, API_CONTRACTS, SECURITY, plus two runbooks |
| 20 | Outstanding external and Mainnet tests documented | Completed and tested | This section, TESTING.md result types, MAINNET_ACCEPTANCE.md |

Not implemented (known gaps, no checklist item changes status for them): wallet replacement old wallet proof and notification email, admin grant UI, admin rate limit, draft editing, an external frequent scheduler.

#### Test results by type

| Type | Status |
|---|---|
| Unit | Passing (see TESTING.md) |
| PGlite integration | Passing (not a hosted Supabase) |
| Hosted Supabase | Blocked by missing credentials or infrastructure |
| Live API (CoinGecko, Jupiter, RPC) | Blocked by missing credentials or infrastructure |
| Wallet | Not tested (five wallets) |
| Mainnet | Not tested |

##### Review follow-ups (2026-12-21)

Fixed: admin Verified failed holds the invoice (second step `admin_release_held_invoice`, no UI yet, call it with the service role through `AdminReviewStore.releaseHeldInvoice`), tolerance cap 100 bps, atomic fail and audit row, recent sign-in for wallet replacement, retry limit 36 attempts. Apply migration `20261221000000`. Still open: old wallet proof and email notification for wallet replacement, real Postgres concurrency check, real mainnet transaction fixtures, a UI button for releasing a held invoice, and an operator routine that runs `admin_unrecorded_reverifications`.

#### Exact user actions to finish external testing

1. Create `.env.local` values (never commit them): `COINGECKO_API_KEY` and `COINGECKO_API_BASE_URL` (Demo `https://api.coingecko.com/api/v3` or paid `https://pro-api.coingecko.com/api/v3`), `SOLANA_RPC_URL` (and optionally `SOLANA_RPC_FALLBACK_URL`), `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN`, `SIWS_URI`, `RATE_LIMIT_SECRET` (16+ characters), `RECONCILE_SECRET` (24+ characters, letters and numbers if reused as `CRON_SECRET`), Supabase URL, anon key and service role key, USDC mint and token program. Optional: `JUPITER_API_KEY`, `JUPITER_API_BASE_URL`.
2. Run `npm run config:check` until it exits 0. Fix each reported variable by name.
3. Follow SUPABASE_RUNBOOK.md: create the project, apply the eleven migrations in order, check RLS, set the redirect allow-list, set up Gmail SMTP with an app password, test signup, verification and password recovery. Record results in this file.
4. Create the first admin by inserting your auth user id into `admin_users` (SQL editor).
5. Deploy to Vercel with the same variables. Call the reconcile endpoint with and without the bearer secret and record 200 and 403. Decide on a frequent scheduler (D-08) or accept the daily cron.
6. Follow MAINNET_ACCEPTANCE.md by hand with small amounts. Fill in the wallet table (Phantom and Solflare first) and the scenario table. Record signatures.
7. Review each failure as a defect. Do not mark any checklist item above as Completed and tested for hosted, live, wallet or Mainnet claims until the evidence is written here.


## Final hardening acceptance checklist (Kiro, 2026-12-26)

Nothing external was run. No item in B, C or D is complete.

### A. Implemented and tested locally
- Verified failed invoice release (admin only, audit, atomic SQL, rejected when no chain proof). PGlite and real PostgreSQL tests.
- Two signature wallet replacement and 48 hour lost wallet recovery with merchant admin review, session revocation (stub table only), recipient snapshot on invoices and requests.
- Admin API rate limiting (shared Postgres counters, fixed 60 second windows, fail closed, trusted IP). Limits: fixed window bursts, one extra database round trip per request, IP trust depends on Vercel headers or `ADMIN_TRUSTED_PROXY_HOPS`.
- Verifier fix for missing token balance lists. Jupiter fixtures: 9 real public historical transactions (not Paydeck acceptance evidence, `paydeck-acceptance` is empty) plus synthetic coverage.
- Real PostgreSQL concurrency suite (`npm run pg:test`): 37 passed, 2 real races fixed in migration `20261226000000`.
- Reconcile workflow file, its YAML test, actionlint clean, overlap idempotency tests.
- typecheck, lint, unit and PGlite integration tests, build.

### B. Implemented but awaiting external testing
- Hosted Supabase: migrations through `20261228000000`, RLS, Auth, session revocation on real `auth.sessions`, OTP email template.
- CoinGecko live data and non-USDC requests. Jupiter order and execute. RPC primary and fallback, including version 1 transaction handling.
- Gmail SMTP and the `SMTP_*` security notifier. Wallet signing and refund signing for Phantom, Solflare, Jupiter Wallet, Backpack, Trust Wallet.
- The GitHub Actions workflow on GitHub (never run), and the Vercel crons (never deployed).

### C. Blocked by missing infrastructure or credentials
- `COINGECKO_API_KEY`, `SOLANA_RPC_URL`, funded wallets, hosted Supabase keys, SMTP account, a deployment and a pushed default branch with the workflow. See the live check table above.
- Real Paydeck Mainnet fixtures (`tests/fixtures/jupiter-mainnet/paydeck-acceptance`).

### D. Requires user action
1. Add GitHub repository secrets `PAYDECK_RECONCILE_URL` (full reconcile URL) and `RECONCILE_SECRET` (same value as the deployment). The workflow file already exists, do not create it.
2. Verify the scheduled workflow runs: run it manually once, then confirm scheduled runs appear and show HTTP 200. Re-enable it if GitHub disables it after 60 inactive days (public repository).
3. Configure hosted Supabase and integrations, and apply all migrations through `20261228000000` in order.
4. Run controlled low value Mainnet acceptance tests (MAINNET_ACCEPTANCE.md).
5. Test the target wallets, including refund signing and submission.
6. Verify the full payment lifecycle and reconciliation (immediate, retry, scheduled) on the deployment.

### Merchant recovery review UI
`/admin/review` includes the merchant recovery queue (`src/features/admin/recovery-review.tsx`). Server contract unchanged; see API_CONTRACTS.md.

## Scheduling architecture (2026-12-28)

Payment reconciliation (primary and backups):
1. Immediate check after Jupiter `/execute` returns a signature. Primary path.
2. Persisted retries: `payments.next_retry_at` with capped exponential backoff (30 s doubling, cap 3600 s, 36 attempts, then Requires Review). Unchanged.
3. GitHub Actions `reconcile` job every 5 minutes, POST `PAYDECK_RECONCILE_URL`. Backup.
4. Vercel cron daily 04:00 UTC, GET `/api/internal/payments/reconcile`. Second backup.

Recovery completion (independent of payments):
5. GitHub Actions `recovery` job every 5 minutes, POST `PAYDECK_RECOVERY_URL`.
6. Vercel cron daily 04:30 UTC, GET `/api/internal/wallet-recovery/complete`.

Authentication: both internal routes accept only `Authorization: Bearer` equal to `RECONCILE_SECRET` or `CRON_SECRET` (constant time compare, secret of at least 24 characters, otherwise 403). Sent in a curl config on stdin, never in a URL or argument. Clients cannot supply a payment status or choose a recovery.

Idempotency: payment attempts are claimed atomically in SQL with a 60 s lease (`claimReconcile`), so overlapping runs cannot settle twice and a crashed worker's claim expires. The sweep never executes or signs a payment, it only verifies on chain state; an ambiguous result (not found, not finalized, RPC error) schedules a retry and is never treated as a definitive failure. Recovery completion runs only through `complete_wallet_recovery`, which re-checks state, the 48 hour cooldown, cancellation and merchant approval under a row lock, so an early or repeated call is a no-op. Neither sweep takes a lock shared with the other.

Failure behavior: the two jobs have no `needs`, separate concurrency groups (`cancel-in-progress: false`) and separate exit codes. A failed recovery sweep does not stop reconciliation and the reverse. Non 2xx, no response, a missing secret or a non https URL each fail the job. Failed runs are visible per job in GitHub Actions. Logs contain only the HTTP status and the response size.

Retry behavior: `curl --max-time 60 --retry 2 --retry-delay 5` retries only transient failures (timeouts, connection errors, HTTP 408, 429, 500, 502, 503, 504). Retrying the POST is safe because both routes are idempotent as described above. Worst case is about 3 x 60 s + 10 s, inside the 4 minute job timeout. Manual `workflow_dispatch` runs and the five minute schedule can overlap safely: the same concurrency group queues them and the SQL claims make any overlap harmless.

Missing `PAYDECK_RECOVERY_URL`: the recovery job emits a `::warning::` annotation on every run and exits 0 (the secret is optional, the daily Vercel cron still completes recoveries). The reconcile job fails on a missing secret.

## Wallet connection fix: approved wallet set and mobile path (implemented, untested on device)

- Wallet lists are limited to Phantom, Solflare, Jupiter Wallet, Backpack and Trust Wallet by exact Wallet Standard name (`src/features/wallet/supported-wallets.ts`). MetaMask and OKX no longer appear. Undetected wallets show "Open in <Wallet> app" on mobile (Phantom, Solflare, Backpack, from official browse deeplink docs) or "Get <Wallet>". Jupiter and Trust have install links only because no browse link was confirmed.
- Implemented, untested on device: Android Chrome flow, each wallet's in-app browser, the registered Wallet Standard names for Trust and Jupiter, and re-login inside the in-app browser (separate cookie context). No wallet is claimed verified.
- Owner action: on an Android phone with each wallet app, tap the open link from Paydeck in Chrome, confirm the wallet appears and signs the SIWS message, and record results here.

## Mobile return to browser flow (implemented, untested on device)

Phantom, Solflare and Backpack can return the user to their own mobile browser after connect and signing, using their encrypted deeplink protocol (details and sources in AUTH_WALLET.md, "Return to browser flow"). Jupiter Wallet and Trust Wallet have no documented return path and only get open in app or install links. **Nothing was run on a device. No wallet compatibility is claimed.** Every row below is `implemented, untested on device` until you record a result.

Known assumptions to confirm on device:
- `MAX_DEEPLINK_URL_LENGTH = 4096` (`src/features/wallet/deeplink/payment-flows.ts`) is a guess. Check the largest real swap transaction.
- Backpack response key name `wallet_encryption_public_key` (the docs are ambiguous).
- Phantom 26.43.1 and later may leave the user in the wallet when redirect validation fails.
- Phantom refunds are unsupported through the deeplink (signAndSendTransaction is deprecated there).
- The replace wallet first signature is kept in `localStorage` key `pd_replace_old_proof` for up to 10 minutes between the two signing trips.
- On the deeplink refund path the refund record is created after connect, so a signer mismatch leaves a created but unsent refund.

Owner test checklist. For each cell, record wallet version, device, browser and outcome. Browsers: A = Android Chrome, B = another Android browser (Firefox, Brave or Samsung Internet), C = iOS Safari.

| Wallet | Flow | A | B | C |
|---|---|---|---|---|
| Phantom | connect and sign in (login) | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Phantom | link (signup/onboarding) | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Phantom | replace wallet (two signatures) | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Phantom | recover wallet | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Phantom | pay | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Phantom | refund (expect the unsupported message, nothing sent) | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Solflare | connect and sign in, link, replace, recover | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Solflare | pay | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Solflare | refund | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Backpack | connect and sign in, link, replace, recover | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Backpack | pay | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Backpack | refund | implemented, untested on device | implemented, untested on device | implemented, untested on device |
| Jupiter Wallet | open in app or install link only (no return path exists) | n/a | n/a | n/a |
| Trust Wallet | install link only (no return path exists) | n/a | n/a | n/a |

Also check on each device: the return page URL has no `data`, `nonce` or `pd_flow` after load; reopening the same return URL shows "This wallet link expired. Start again."; cancelling in the wallet shows "You cancelled in your wallet."; leaving the wallet open without returning shows the "switch back to your browser" hint; in Chrome the redirect opens the same tab or a new tab and the flow still completes (localStorage).

## Checkpoint 2 handoff (auth return destinations and guest invoice checkout)
**Done in code (PGlite and doubles, nothing live):** shared return-destination validator and its use everywhere; `/i/<reference>` two-option page; guest USDC direct transfer order, RPC broadcast, independent verification; uniform unavailable responses and rate limits; guest receipt with optional signup link; swap engine refuses accountless payers.
**New RPC methods:** `getTokenAccount` (getAccountInfo jsonParsed) and `sendTransaction` on `SolanaRpc`. Their request and response shapes follow the Solana JSON-RPC docs and are NOT verified against a live endpoint.
**NOT verified:** guest wallet connect and signing in Phantom or Solflare (desktop and mobile deeplink with the USDC-only context), browser rendering of the new page and checkout, a live broadcast and finalization of a direct transfer, hosted Supabase.
**Behavior notes:** guest pays the invoice nominal USDC target exactly. The guest wallet pays the network fee (and the rent for the merchant USDC account if it does not exist yet), as for other transfers. Signed in users paying USDC directly are still unsupported (`unsupported_token`). Orders for a guest expire after `PAYMENT_ORDER_EXPIRY_SECONDS` (default 60) or the invoice expiry, whichever is first.

## Checkpoint 3 handoff (portfolio, mint search, payment eligibility)
**Done in code (doubles only):** wallet portfolio (RPC accounts for both token programs, per mint aggregation, CoinGecko valuation in NGN, USD or EUR), mint address search with explicit outcomes, per payment eligibility with balance, frozen, settlement, liquidity, volume, impact, freshness and Token-2022 rules, server recheck at order creation, shared threshold config, logo allowlist (CSP updated).
**Removed:** the CoinGecko "top pools" token list (`listTokens`, `topSolanaPools`, `snapshotsFromPools`). The selector no longer shows tokens the wallet does not hold.
**Behavior changes to know:** `GET /api/tokens` now needs `?currency=`. Transfer fee tokens are no longer always rejected: they pass only with a readable fee config and a known settlement minimum, and username payments (no minimum) still reject them. Payment time market refresh now accepts a cached snapshot only within 2 min (was 5 min).
**Gaps (superseded by the approved decisions handoff below):** no stored currency preference; wallets with more than 100 mints are only partly priced; CoinGecko `image_url` on pools `included` tokens and live RPC response shapes are not verified; transfer fee routing is unverified on a live route.

## Checkpoint 4 handoff (automatic invoice input calculation)
**Done in code (doubles only):** invoice orders for signed in payers calculate the input on the server: fresh CoinGecko estimate, ExactIn `/order`, compare expected USDC with the invoice minimum, requote from the shortfall ratio (max 4 quotes, 25 s budget), stop on insufficient balance, never return an insufficient order, revalidate at execute (`order_insufficient`). Review shows invoice amount, minimum, token, balance, calculated input, expected output, price impact, swap fee, platform fee and mint, slippage, network fee, ATA rent (RPC) and total cost as separate rows.
**Limitation:** Jupiter has no exact output, so sufficiency is a quote time judgement on `outAmount`. Fill at the slippage threshold can still be Underpaid (the review warns). Proportional scaling can fail on high impact routes. Keyless Jupiter spacing makes 4 quotes take 6 to 8 seconds.
**Behavior changes:** `inputAmountBaseUnits` is optional and ignored for invoices and required for username payments; `createOrder`/`createTargetOrder` take an optional amount; `PaymentRow.required_minimum_usdc_base_units` is typed; Failure gained optional `detail`.
**Not verified:** live Jupiter and CoinGecko, wallets, browser rendering, devices.

## Checkpoint 5 handoff (camera QR scanner)
Code: `src/lib/qr/parse.ts`, `src/lib/qr/scanner-controller.ts`, `src/features/scanner/{qr-scanner.tsx,frame-source.ts}`, mounted on `/`, `/app` and `/app/pay`. Decision D-22. New dependency `jsqr` 1.4.0. Header change `camera=(self)` in `next.config.ts` and CSP `media-src`. Verified: typecheck, lint, tests, build. NOT verified: any real camera or browser (see TESTING.md checkpoint 5). Next: checkpoint 6.

## Checkpoint 6 handoff and phase verification (2026-12-29)

| Item | Verified locally (mocks, PGlite, real Postgres) | Verified against test or staging | Verified live | Not verified due to environment |
|---|---|---|---|---|
| Invoice settlement, tolerance, expiry, verification, Requires Review, admin review | yes | no | no | live chain |
| RLS, constraints, migrations in order (PGlite and `npm run pg:test`) | yes | no | no | hosted Supabase |
| Auth return destinations, guest USDC checkout, no open redirect | yes | no | no | browser flows |
| Portfolio, eligibility, input calculation | yes (doubles) | no | no | CoinGecko, Jupiter, Solana RPC |
| QR parser and scanner controller | yes | no | no | real cameras, browsers |
| Phantom desktop and mobile, Solflare desktop and mobile | no | no | no | NOT VERIFIED (no wallets or devices) |
| Env and bundle boundary | yes (`tests/unit/env-boundary.test.ts`) | no | no | deployed bundle |

**Remaining issues:** invoice stored status code stays `open` and is shown as Awaiting Payment (D-18); the preferred currency is now stored on the account (D-23, see the approved decisions handoff below); wallets with more than 300 mints are partly priced; `config:check` live checks are blocked without credentials (exit 1 is expected here).

## Approved decisions phase handoff (2026-12-30, branch `product-model-consolidation`)
Decisions D-23 to D-32 in DECISIONS.md. Done in code (doubles, PGlite and local PostgreSQL only):
- Preferred currency on the account (`20261230000000_preferred_currency.sql`, `GET` and `PATCH /api/account/preferences`, settings selector) and its use across the app; browser currency storage removed.
- Direct USDC for signed in payers, SOL network fee check, swap sizing from the worst case output, Token-2022 transfer fee tokens behind `TOKEN_2022_TRANSFER_FEE_SUPPORT` (default off).
- Portfolio batching (top 50 shown, 300 mint ceiling, no cache), public invoice payment-order rate limit (`PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN`, `PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN`), execute `401` without credentials (guest proof is the `guestWallet` body field, mismatches get `404`), replace wallet stash bound to the user.
- Landing page scanner removed; signed in visitors on `/login` are forwarded to the app.
- Payment Request removal migration edited in place: duplicate confirmed payment stop (`23505`), only never-submitted request attempts deleted, in-flight payments kept (D-32, D-33). If the earlier version of that file already ran anywhere, do not re-run it; use the checks in SUPABASE_RUNBOOK.md. Apply order: `20261229000000` then `20261230000000`.

Checks (2026-12-30): typecheck and lint exit 0; `npm test` 79 files passed and 2 skipped, 1232 tests passed and 34 skipped; build exit 0; `npm run pg:test` 44 passed; `config:check` exit 1 (expected without credentials).

**Open items for the owner:** MAINNET_ACCEPTANCE.md steps M to Q. Step Q decides whether `TOKEN_2022_TRANSFER_FEE_SUPPORT` may be turned on. If Jupiter's quote already includes the transfer fee, a code follow-up is needed to skip the fee add-on for that token (only the single flag exists). Hosted Supabase: apply migrations 19 and 20 as described in SUPABASE_RUNBOOK.md. NOT verified live: Jupiter `otherAmountThreshold` and `slippageBps` on real orders, CoinGecko multi address batches and credit cost, rate limiting behind the real proxy, any wallet or device.

## Embedded wallets handoff (Openfort, 2027-01-11, branch openfort-wallets)
Built: Openfort embedded wallets with Supabase third party login, Create a wallet or Connect my wallet in onboarding, passkey recovery with a password fallback, SIWS binding (`POST /api/wallet/embedded/link`), sign-only signing in all payment flows, server submitted embedded refunds (`POST /api/refunds/[reference]/submit-signed`), Deposit with QR, Export key, replacement with `newWalletKind`, and an optional Paydeck passkey confirmation at Send. Decisions D-36, D-39, D-40, D-41. The feature is hidden and inert unless the Openfort keys are set and migration 21 is applied. Privy was evaluated and set aside, and the `embedded-wallets` branch stays unmerged.

**Setup steps for the owner (details in DEPLOYMENT.md):**
1. Apply migrations `20261231000000_embedded_wallets.sql` then `20261231010000_passkey_send_check.sql` in the Supabase SQL editor.
2. Create an Openfort project at dashboard.openfort.io (free plan, 2,000 operations a month, hard stop at 402).
3. Copy the publishable key (`pk_test_` or `pk_live_`). No secret key is needed. Do not put one in Vercel.
4. In Embedded wallet keys (Shield) click Create keys, store the encryption share (shown once), copy the Shield publishable key.
5. In Providers add the Supabase provider with the project URL and the anon or publishable key (per environment).
6. Add the production origin (https://paydeckapp.vercel.app) and each preview origin as allowed origins in Openfort.
7. Leave gas sponsorship and fee sponsorship off.
8. In Vercel set `NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY` and `NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY` (optional `NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL`, a public https RPC without a key).
9. Redeploy and run `npm run config:check`.
10. Run MAINNET_ACCEPTANCE.md step R.

**Checks (2027-01-11):** `npm run typecheck` exit 0; `npm run lint` exit 0; `npm test` 100 files passed and 4 skipped, 1563 tests passed and 44 skipped; `npm run build` exit 0; `npm run pg:test` 5 files and 54 tests passed. `npm audit --omit=dev`: 10 low (elliptic via `@ethersproject/*`, no fix), 0 moderate, 0 high, 0 critical; a `ws` override was added (D-41).

**Known limitations:**
- Export key shows the key to Paydeck's page code in the browser (an XSS could read it). It is never sent to the server.
- `OpenfortProvider` mounts the SDK modal (closed). Paydeck never opens it. Checked by source scan only.
- If the Paydeck passkey is lost, the owner cannot send from Paydeck or turn the check off. Recovery is Export key, move funds, replace the wallet.
- Passkeys are tied to the host of `NEXT_PUBLIC_APP_URL`, so they do not carry over to previews. Browsers without `getPublicKey` cannot enable the check.
- Paydeck cannot ask Openfort whether an address is an Openfort wallet (no server credential). The SIWS signature proves key control.
- At the free plan limit (402) signing stops and there is no fallback signer.
- `config:check` still requires mainnet-beta, because the devnet test mode branch is not merged into main.

**NOT verified (open items):** nothing ran in a browser, with a real Openfort project, a real wallet, a real passkey or authenticator, or live services. Specifically: the Supabase token exchange and Openfort accepting it; `connectOnLogin: false` reconnecting a returning wallet without prompts; whether the provider opens its modal by itself; passkey creation, PRF fallback detection and the PRF error shape; password recovery on a second device; `signTransaction` with v0 Jupiter message bytes and 64 or 65 byte signatures; operation counting and the 402 error shape; `exportPrivateKey` verification; CSP completeness; the Paydeck WebAuthn flows in real browsers (`getPublicKey`, RS256 on Windows Hello, counters); lazy chunk bundle size; the 10 setup steps; hosted Supabase (migrations tested on PGlite and local PostgreSQL only). The Openfort docs MCP was not reachable, docs came from the `.md` pages at https://www.openfort.io/docs/ and the package type definitions.

**Export key (branch passkey-reset-export):** Reveal step added, key shown 30 seconds, fresh passkey confirmation first when the check is on (`POST /api/passkey/confirm`, no migration change). Openfort's built in Export key screen is not isolated (D-42), so it is not used. Not verified in a browser.

**Passkey check email reset (branch passkey-reset-export, D-43):** Settings link "I lost my passkey", emailed code, request, 48 hour wait, cancel, completion by the daily recovery sweep. Apply migrations in this order: `20261231000000_embedded_wallets.sql`, `20261231010000_passkey_send_check.sql`, `20261231020000_passkey_reset.sql`. No workflow or cron change. Before the third migration the reset is hidden. Not verified in a browser or with real email.
