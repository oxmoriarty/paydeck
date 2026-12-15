# Architecture Decision Record

This document records approved decisions and gates that remain to be verified.

## Approved decisions

| Area | Decision |
|---|---|
| Product name | Paydeck |
| Product | Universal non-custodial Solana payments |
| Network | Solana Mainnet |
| Wallet custody | External wallets only (embedded wallets were removed, D-50). Paydeck never holds keys |
| Account model | One account with Personal or Merchant type |
| Wallet count | One verified wallet per account |
| Settlement asset | USDC |
| Settlement destination | Connected recipient wallet |
| Market data | CoinGecko exclusively |
| Swap execution | Jupiter Swap API V2 `/order` + `/execute` |
| On-chain verification | Solana RPC, independently in backend |
| Custom program | None |
| Solana Pay | Excluded from v1, revised: scanner reads Solana Pay transfer requests only (D-37) |
| Username | Unique identity mapped server-side to verified wallet |
| Fiat denominations | NGN, USD, EUR |
| Invoices | One successful transaction per invoice |
| Partial invoice payments | Not supported |
| Underpayment | Record Underpaid; no top-up; funds remain received |
| Overpayment | Accepted; full output delivered to merchant |
| Refunds | Separate merchant-initiated full or partial USDC transaction |
| Guest checkout | Merchant invoices only, USDC only direct transfer (D-19) |
| Authentication | Email/password, username/password, SIWS |
| Database/auth | Supabase Auth + PostgreSQL + RLS |
| Email | Gmail SMTP through Supabase custom SMTP |
| Hosting | Vercel for hackathon |
| UI stack | Next.js, React, TypeScript, Tailwind, Lucide |
| UI brand | Charcoal/zinc/cyber lime/sky cyan/white/warm gray |
| Wallets | Phantom and Solflare mandatory; Jupiter Wallet, Backpack, Trust Wallet targets |
| Coinbase Wallet | Removed from target list |
| Token-2022 | Extension detection and compatibility verification |
| Agent workflow | Kiro build; Antigravity verify/fix; Codex UI polish; Kiro + Antigravity final regression |

**Final hardening (2026-12-26): GitHub Actions backup committed.** Hierarchy: 1 immediate reconciliation after `/execute` returns a signature (primary, unchanged), 2 persisted retries (36 attempts, about 29 hours, then Requires Review), 3 GitHub Actions every five minutes (`.github/workflows/reconcile.yml`), 4 Vercel daily cron (kept, Hobby allows nothing faster, and it costs nothing). Actions was chosen over cron-job.org because it needs no extra account and has a real secret store. Trade-offs: best effort schedule, 60 day inactivity disable on public repositories, plan minutes on private ones, and write access to the repository can read the secrets through a modified workflow. The workflow calls the existing authenticated route and holds no reconciliation logic. The user only adds `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET`.

## Decisions requiring implementation-time verification

These are explicit gates, not permission to guess.

### D-01 — CoinGecko API access
**Status (2026-12-10): unverified.** No API key exists. The keyless CoinGecko MCP returned a `simple/price` result for `usd-coin` in usd, ngn and eur, which suggests those vs_currencies work on that path, but plan, onchain endpoint access, rate limits and cache rules are not verified. Needs the user's key (Phase 2 gate).

**Phase 2 update (2026-12-10): still unverified, needs the user.** Endpoints were read from the public docs (`https://docs.coingecko.com/demo/reference/endpoint-overview.md` and `https://docs.coingecko.com/reference/endpoint-overview.md`, fetched 2026-12-10). The Demo (free) overview lists these under Onchain: Top Pools by Token Address, Top Pools by Network, Token Price by Token Addresses, Token Data, Token Info. `/exchange_rates` is listed for Demo. The keyless skill notes say `/onchain` needs a key (keyless returns 401). The Phase 1 note about an Analyst+ badge on the "Onchain Price overview" page conflicts with the Demo endpoint overview, so it must be confirmed with a real key. No call was made with a key. Cache and update cadence text did not render in the fetched pages, so cache TTLs in code are conservative choices (list 2 minutes, mint inspection 5 minutes, payment time checks always refetch), not documented cadences. Demo rate limit per docs: 100 calls/min. Required: user's key, `COINGECKO_API_BASE_URL` (`https://api.coingecko.com/api/v3` for Demo, `https://pro-api.coingecko.com/api/v3` for paid) and one live smoke test per endpoint.

Verify the user's actual plan, API key type, supported endpoints, rate limits, cache rules, and whether required Solana on-chain endpoints and fiat currencies are available without a paid upgrade. If an endpoint is unavailable, stop and present options. Do not substitute Jupiter or RPC market data.

### D-02 — Solana RPC provider
Select a provider only after confirming a genuinely usable free tier with no card requirement. Record rate limits, transaction-history availability, commitment support, and reliability. Configure primary and fallback if both are acceptable. **Phase 6 (2026-12-15):** `SOLANA_RPC_FALLBACK_URL` is wired in `src/lib/solana/rpc.ts` and `rpc-mint.ts`. It is used for Solana RPC reads only, and only when the primary is unreachable or returns a non-2xx status. A valid primary answer (including "not found" or a JSON-RPC error) is never re-asked of the fallback, so the fallback cannot be used to shop for a result. It is never used for CoinGecko or Jupiter. Public RPC may be used for development testing but not assumed suitable for deployment.

### D-03 — Wallet library compatibility
Choose the current maintained Solana Kit/Wallet Standard integration after verifying current official documentation and support for the five target wallets. Test desktop and mobile separately. Phantom and Solflare are release-blocking mandatory wallets.

### D-04 — Jupiter receiver flow
Verify the current `/order` request/response and `/execute` schemas. Confirm `receiver` behavior and associated token account handling with current official docs and a low-value Mainnet transaction. Do not assume an untested field or flow.

**Status (2026-12-10): docs verified, Mainnet transaction pending.** Schemas and `receiver` semantics were read from the official Jupiter docs (URLs and conflicts in HANDOFF.md, Phase 3). The low-value Mainnet transaction was not performed because no key, RPC or funded wallet exists. Open: per-router ATA creation (JupiterZ error code 2 suggests it may not create one), co-signed transaction signing with Phantom and Solflare, keyless taker orders. Approval owner: user.

### D-05 — USDC mint
**Status (2026-12-10): verified.** Mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` is listed for Solana on Circle's official USDC contract address page (https://developers.circle.com/stablecoins/usdc-contract-addresses). A Solana mainnet `getAccountInfo` call (jsonParsed) on the public RPC returned owner `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (the classic SPL Token program, not Token-2022), `decimals` 6, type `mint`. Both values are set in `.env.example`. Mint and program are public, not secrets. Approval owner: user (confirm).

Original requirement: use the canonical Solana Mainnet USDC mint from an authoritative source and configure it explicitly. Do not accept a symbol-only match. Verify token program and mint address.

### D-06 — Minimum acceptable invoice settlement
Product rule is that the received USDC output must meet the invoice's configured minimum acceptable settlement amount. Define the default tolerance and rounding policy before launch. Do not silently invent a settlement tolerance. Store the invoice's settlement target and minimum in integer base units.

**Phase 6 (2026-12-15): APPROVED. Option 2 at 50 bps (0.5%) is the default.** Invoice minimum acceptable settlement is `ceil(target * (10000 - bps) / 10000)` in USDC base units (BigInt), so exactly 99.5% of the target is Paid and one base unit less is Underpaid. The tolerance applies to invoices only (Payment Requests, which once required the full target, were removed: see D-18). Underpaid is terminal: no top-up, no automatic refund; the merchant may refund or create a new invoice. Overpayment is Paid, the excess is recorded and the merchant keeps it. Each settlement stores expected, actual, tolerance and minimum in `payments.settlement_evidence`, and the invoice stores the tolerance used. The minimum comes from the amount the backend measured on chain (finalized token balances), never from a client or Jupiter value.

Configuration: `INVOICE_SETTLEMENT_TOLERANCE_BPS`, integer 0 to 100 (review follow-up 2026-12-21: the first Phase 6 build allowed 0 to 10000, which let a typo accept almost any amount; 100 bps is the top of the 50 to 100 bps option range below), default 50, validated in `src/lib/env.ts`, `src/lib/invoices/settlement.ts`, `config:check` and a database check on `invoices.settlement_tolerance_bps`. An invalid value is rejected with an error naming the variable instead of falling back. Changing it never alters existing invoices (the minimum is stored per invoice). The older text below records the options considered; where it says 0 bps default or a 0 to 100 range, this paragraph supersedes it.

**Phase 4 (2026-12-10): was NOT APPROVED, conservative default of 0 bps. Superseded by the Phase 6 approval above.**

Options considered:
1. **Zero tolerance, minimum equals target (implemented default).** Any shortfall, even 1 base unit, makes the invoice Underpaid and consumes it. Simplest to explain, safest for the merchant. Cost: normal slippage (Jupiter default is around 0.5%) can make a payer who sent the suggested amount Underpaid, and an Underpaid invoice cannot be topped up. The UI mitigates this with a payer side buffer suggestion (1.5%, estimate only) and a visible warning when the quote's worst case is below the minimum. The server also refuses an order whose expected output is below the minimum.
2. **Small fixed tolerance, for example 0.5% to 1% (50 to 100 bps).** Fewer Underpaid outcomes from slippage. The merchant may receive up to that share less than the invoice. Needs a business decision on who absorbs it.
3. **Per invoice merchant chosen tolerance within a cap.** Most flexible, adds UI and an extra stored field, and makes merchant support harder.

Rounding (implemented): 1 USDC is treated as 1 USD (no separate USDC price lookup). The target is the fiat amount converted with the D-07 rates and rounded UP to the next USDC base unit. The minimum is `ceil(target * (10000 - bps) / 10000)`, never above the target and never below 1.

Configuration (superseded, see Phase 6 above): `INVOICE_SETTLEMENT_TOLERANCE_BPS` (was 0 to 100, default 0, invalid values fell back to 0). The value is applied when an invoice is created and stored on the invoice as an integer minimum, so changing it never alters existing invoices.

Recommendation: option 2 at 50 bps (0.5%), applied to the minimum only, because it matches the price impact warn threshold and removes most slippage caused Underpaid outcomes without hiding a large shortfall. Keep the target at the full amount. Approved by the user on 2026-12-15.

Open sub-question: should the USDC price depeg be handled by a CoinGecko USDC price lookup instead of the 1 USDC = 1 USD assumption? Not implemented.

### D-07 — CoinGecko data-to-fiat calculation
**Phase 2 (2026-12-10):** implemented with `GET /exchange_rates` (BTC-to-currency, listed for Demo and paid). USD to X rate is `value[x] / value[usd]` with exact bigint math, all three must have `type: fiat`. The endpoint documents no source timestamp, so the conversion timestamp is our `fetchedAt`; rates older than 5 minutes are refused and a failed refresh serves cache only while at most 5 minutes old. On-chain values are USD, converted with these rates. Live verification pending a key.

Document which supported CoinGecko endpoints and currency conversion rates are used for NGN, USD, and EUR. Validate timestamps and stale-data behavior. Do not assume every endpoint supports all currencies directly.

### D-08 — Background reconciliation
Select a no-cost scheduling/reconciliation mechanism compatible with deployment limits. If no reliable scheduled execution is available, implement a safe user-triggered/server-triggered reconciliation fallback and document the operational limitation.

**Phase 5 (2026-12-10): fallback implemented, scheduler needs the user.** Vercel Hobby cron runs at most once per day (docs checked 2026-12-10), so `vercel.json` ships a daily sweep that also covers refunds. On demand reconciliation (checkout polling, refund verify polling, receipt re-check) is the primary path. Frequent sweeps need a GitHub Actions schedule, an external cron or `pg_cron`. Options and limits are in DEPLOYMENT.md. Not run on Vercel. Approval owner: user.

**Phase 6 (2026-12-10): persisted reconciliation.** Immediate verification after `/execute` is primary, the scheduled sweep is backup, retry state is persisted (attempts, `next_retry_at`, attempt log), backoff is `min(30 * 2^(n-1), 3600)` seconds without jitter, 36 attempts (about 29 hours) then Requires Review (raised from 12 attempts, about 5 hours, on 2026-12-21). Chosen external scheduler candidate: cron-job.org (free, every minute possible, custom headers; sources and caveats in DEPLOYMENT.md, checked 2026-12-10, not assumed permanent). GitHub Actions is the alternative where a real secret store matters. Neither is configured; Vercel Hobby keeps its daily cron. Approval owner: user (account creation and secret entry).

### D-09 — Gmail SMTP
Verify sending limits and test verification and reset emails. Do not expose SMTP credentials to the browser.

### D-10 — Production terms
Confirm the intended use is permitted under the chosen Vercel and Supabase plan terms. The initial deployment is a hackathon target, not a claim of unrestricted commercial production suitability.

**Status (2026-12-10): unverified.** Vercel and Supabase plan terms were not reviewed against the intended use. Treat the deployment as a hackathon target only. Approval owner: user.

### D-11 — Phase 4 behaviors not fixed by the spec (Kiro, 2026-12-10, for review)
- **Draft invoices:** implemented in Phase 6 FEAT-004 (see PAYMENT_FLOWS.md and DATABASE.md). Drafts are private, never payable, never expire, and are published explicitly. There is still no draft editing flow: a merchant cancels a draft and creates a new one.
- **Token denominated requests:** USDC (no price needed) and, since Phase 6 FEAT-005, any token that passes CoinGecko eligibility with a fresh price (stored as mint, decimals and exact base units; USDC owed recomputed at creation and at each payment start; zero tolerance). The requester is always settled in USDC.
- **Request payer rules:** a request with a named payer can be read and paid only by that account. A request without a named payer is payable by any signed in account (not by guests). One confirmed payment closes the request.
- **Order amount rule:** invoices and requests reject an order whose expected USDC output (Jupiter `outAmount`) is below the minimum. The worst case (`otherAmountThreshold`) below the minimum is shown to the payer as an Underpaid risk but is not blocked.
- **Guest payments:** guest payer authorization is the unguessable payment reference plus the payer wallet signature on the exact ordered transaction. Guests are treated as guests even if signed in on the public invoice route, so these payments do not appear in an account's activity.
- **Recipient lookup:** username lookup requires a signed in account. Unknown, wallet less and own accounts return the same response. A signed in user can still confirm that a username exists when it is valid, which the payment flow needs. Rate limits apply.
- **Recipient reference:** stateless HMAC token (10 minute life) keyed from `RATE_LIMIT_SECRET` with a purpose label. Rotating that secret invalidates open references.

### D-12: Phase 5 refund behaviors not fixed by the spec (Kiro, 2026-12-10, for review)
- **Signer and destination:** the transaction fee payer, token authority and only signer is the wallet that received the original payment (stored on the payment). The destination is the original verified payer wallet (guest wallet for guest payments). The browser sends only a payment reference and an amount.
- **Reservation:** the refundable amount is the verified received USDC minus refunds that are confirmed, submitted, in review, or still inside a 5 minute signing window. An unsigned refund releases its amount after the window. A refund whose signature never lands releases its amount after its blockhash expires and the backend finds nothing on chain.
- **Exactness:** a refund is confirmed only when the payer's USDC account gained exactly the refund amount, the merchant's USDC account lost at least that amount, the merchant signed, and the blockhash matches the one the server issued. Any other result goes to Requires review (never auto retried, no automatic refunds).
- **Payer token account:** if the payer has no USDC account the transaction creates it (idempotent) and the merchant pays the rent (about 0.002 SOL). The merchant is told the lamport amount in the API response. The UI does not display it yet.
- **Broadcast:** the merchant wallet broadcasts through its own RPC using Wallet Standard `solana:signAndSendTransaction`. The server never submits a refund, so wallets without that feature cannot refund. The signed transaction is not relayed through Paydeck because the spec limits RPC to inspection and verification.
- **Who sees refunds:** the merchant, the payer account and a guest holding the payment receipt link see the amount, status and signature on the receipt. Wallet addresses of the merchant are not shown to the payer.
- **Refund of an Underpaid or overpaid payment:** allowed up to the verified received amount. The spec does not say that an invoice becomes unpaid or reopens after a refund. It does not: invoice state is final.
- **Partial limits:** any amount from 0.000001 USDC up to the remaining refundable amount. No minimum, no per day limit.
- **Mainnet wallet network note:** the chain id sent to the wallet is `solana:mainnet`.

### D-15: Phase 6 review follow-ups (Kiro, 2026-12-21)
- **Tolerance ceiling 100 bps.** The product decision is 50 bps. D-06 listed 50 to 100 bps (0.5% to 1%) as the acceptable range, so 100 is the ceiling. At 10000 any positive amount would settle as Paid. Product owner may lower it further.
- **Retry limit 36 attempts (about 29 hours).** Attempts are spaced by the persisted backoff, so this is close to wall time when a poll or a frequent scheduler runs. With only the Hobby daily cron, attempts happen once a day, so exhaustion takes far longer. Unattended payments still depend on someone polling or on an external scheduler (DEPLOYMENT.md).
- **Wallet replacement step-up.** A sign in within 15 minutes is required. Not done: a signature from the old wallet (needs a second wallet prompt, and a user who lost the old wallet could not recover), email notification (no mail sender besides Supabase Auth emails), a cool-down for open invoices. These stay open and are listed in HANDOFF.md.
- **Synthetic transaction fixtures.** Not fixable here (no mainnet access). Capturing real Jupiter swap transactions is a launch gate in MAINNET_ACCEPTANCE.md and HANDOFF.md.

### D-13: Admin Review dashboard (approved internal feature, Kiro, 2026-12-20)
- **Authorization:** `admin_users` table, not an env allowlist, so an admin can be disabled without a deploy and the check is auditable in SQL. Non admins get 404. No admin UI to grant admin yet: insert rows with the service role.
- **Verified successful** never trusts the admin: it re-runs the shared verification and settlement path. If evidence is insufficient or the chain is unreadable, the payment stays in Requires Review and the decision is recorded with that result.
- **Verified failed** also re-runs verification first. If the chain proves the payment, the result is confirmed. If the chain is temporarily unreadable, it stays in review. Only a permanently unverifiable payment is closed as `failed` (`admin_verified_failed`). The invoice is not released: it stays `processing` (held) because funds may have arrived, and an admin must take a second explicit step, the verified release (`admin_release_failed_invoice`), which needs finalized on-chain failure evidence and a reason. The earlier proof-free `admin_release_held_invoice` was removed on 2026-12-24. The decision and the state change are written in one SQL transaction (`admin_fail_and_record`). The re-verification steps before it (reopen, reconcile) cannot be one transaction because they read the chain; `admin_unrecorded_reverifications` finds any that crashed before a decision row was written.
- **Unresolved and Potentially suspicious** only append an audit row. The payment stays in Requires Review. The latest decision is shown in the queue.
- **Out of scope by design:** setting Paid directly, manual invoice settlement, admin refunds.

## D-11 Refund signing for sign only wallets (2026-12-10)

- Options: (a) require `solana:signAndSendTransaction` only; (b) accept `solana:signTransaction` and relay through the server; (c) accept it and broadcast from the browser.
- Chosen: (a). (b) is a signing relay and is forbidden. (c) needs a public browser RPC endpoint that does not exist and adds an unverified path.
- Revisit when a mandatory wallet is shown to lack signAndSendTransaction in testing. Approval owner: user.

## Decision process

For every unresolved item, document:
- evidence and official source,
- date checked,
- options considered,
- cost/card requirements,
- technical and product impact,
- recommended option,
- approval owner,
- final decision.

### D-14: Configuration verification and external test status (Kiro, 2026-12-10)
- **Config check is presence and shape only.** No network call, no value output. A passing check does not prove a key works. Live checks stay blocked until the operator runs them with real credentials.
- **CoinGecko plan** is inferred from the base URL host (`api.coingecko.com` Demo header, `pro-api.coingecko.com` paid header) because the client already selects the header that way. Any other host is invalid. There is no keyless mode and no default URL (D-01 unchanged).
- **Jupiter** key and base URL stay optional (keyless tier). **RPC fallback** is optional, must differ from the primary, and is for reads only.
- **SMTP and the auth redirect allow-list** are Supabase dashboard settings the app cannot read. They are covered by the runbook and manual evidence, never by the config check.
- **Status vocabulary** for acceptance items is fixed: Completed and tested, Implemented but external testing pending, Blocked by missing credentials or infrastructure, Not implemented. "Completed and tested" means unit or PGlite tests pass and no external system is needed to make the claim.

- **Verified failed invoice release (final hardening).** An admin can release a held invoice only after the backend itself proves the transaction failed at finalized commitment (`POST /api/admin/review/[reference]/release`). The database re-checks state under row locks and rejects stale evidence, so two admins, a paid invoice, a cancelled invoice, another in-flight or settled attempt, or a duplicate cannot produce a second or unsafe release. Admins can never mark Paid. An invoice past its expiry becomes `expired`, never reopened with a new expiry.

## D-16: Scheduler coordination (2026-12-28)
Payment reconciliation and wallet recovery completion are separate jobs, routes and concurrency groups with no shared locks or `needs`. Immediate reconcile stays primary, scheduled sweeps are backups, backoff and rate limiting are unchanged. Retrying the POST with curl `--retry 2` is accepted because both routes are idempotent. A missing optional `PAYDECK_RECOVERY_URL` produces a warning annotation instead of a silent notice. Details in DEPLOYMENT.md "Scheduling architecture".

## D-17: Mobile return to browser via wallet deeplinks (2026-12-10)
- **Choice:** use the encrypted deeplink protocol that Phantom, Solflare and Backpack publish, with a return route on Paydeck. It works in any mobile browser and keeps the user out of the wallet in-app browser. Status: implemented, untested on device.
- **Mobile Wallet Adapter, not adopted now.** Checked 2026-12-10 ([web apps](https://docs.solanamobile.com/get-started/web/apps.md), [installation](https://docs.solanamobile.com/get-started/web/installation.md), [UX guidelines](https://docs.solanamobile.com/get-started/web/ux-guidelines.md), [Local Network Access](https://docs.solanamobile.com/recipes/mobile-wallet-adapter/local-network-access.md)). Android Chrome and Chrome PWAs only, so other Android browsers and iOS are out. Documented wallets are Seed Vault Wallet, Solflare and Phantom (2 of the 5). It needs the Local Network Access prompt and connect plus signMessage in one user gesture. It adds a dependency and a second signing path. Revisit as an Android Chrome only enhancement after device tests.
- **State in localStorage, not sessionStorage or the server.** Android can open the redirect in another tab. A server store would hold a secret key outside the browser. Trade-off and mitigations (10 minute TTL, single use) are in AUTH_WALLET.md.
- **No path for Jupiter Wallet and Trust Wallet.** Jupiter documents only an extension and QR/WalletConnect. Trust docs could not be fetched in text form. Both keep install links and say they cannot return to the browser.
- **Phantom refunds unsupported through the deeplink** because signAndSendTransaction is deprecated there and refunds need send and sign. No client broadcast or server relay was added.
- **URL length cap 4096** is an assumption, to be checked on device.

## D-18: Payment Requests removed; Normal Pay and Merchant Invoices only (2026-12-29)
- **Choice:** remove standalone Payment Requests entirely (UI, routes, API, services, types, tests, fixtures, docs and database objects). Paydeck has two payment shapes: Normal Pay (pay a Paydeck user by username or QR) and Merchant Invoices. The shared payment engine, Jupiter routing and independent on-chain verification are unchanged.
- **No compatibility.** No data preservation, no adapter and no old link support. `/app/requests`, `/api/payment-requests` and `req_` references no longer exist. Migration `20261229000000_remove_payment_requests.sql` drops the table, the `payments.payment_request_id` column and the request functions, and redefines the functions that referenced them. Earlier migrations were not edited.
- **One status model.** Invoice: Draft, Awaiting Payment (stored `open`), Processing, Paid, Underpaid, Expired, Cancelled. Payment: Initiated, Awaiting Signature, Submitted, Confirming, Confirmed, Failed, Expired, Requires Review. Transitions are enforced in the database and mirrored by one TypeScript map per entity. The stored `open` code was kept instead of renaming it to `awaiting_payment`, because a rename would rewrite every function and row for no behavior change; only the label is Awaiting Payment.
- **Invoice rules (unchanged or confirmed):** Merchants only; one successful transaction per invoice; no partial payments; Underpaid cannot be topped up; overpayment is Paid with actual received and excess recorded; recipient wallet snapshot is immutable; expiry 15 minutes, 1 hour or 24 hours with 15 minutes default; `INVOICE_SETTLEMENT_TOLERANCE_BPS` is an integer 0 to 100, default 50 when unset or empty, validated in `src/lib/env.ts` and `src/lib/config-check.ts`; minimum is `ceil(target * (10000 - bps) / 10000)` and both the nominal and minimum amounts are available.
- **Refunds** stay a separate merchant-signed USDC transaction that references the original payment. They never reverse the invoice.

## D-19: Guest invoice checkout is USDC only, direct transfer (2026-12-29)
- **Choice:** guests pay in USDC with a server-built SPL transfer broadcast through RPC. No swap, no Jupiter, no token eligibility. Multi-token checkout needs an account (login or signup returns to the invoice).
- **Why:** removes the largest guest attack surface (arbitrary mints, quote manipulation, swap routing) and keeps the recipient, amount and currency fully server decided. Verification, idempotency, duplicate-signature protection and finality are the existing payment engine.
- **Return destinations:** one allowlist validator, no open redirect, fallback `/app`. The invoice page always reads fresh data after login.
- **Uniform unavailable state:** unknown and non-payable invoices are indistinguishable to prevent enumeration, at the cost of a paid-invoice link no longer showing "paid" to a visitor (the receipt link does).

## D-20: Portfolio from the wallet, valued by CoinGecko; visibility separate from eligibility (2026-12-29)
- **Choice:** token choices come from the wallet's own accounts (RPC), then CoinGecko identifies and values each mint. No discovery or popular token list. Listed means spendable > 0 and a positive reliable value in the user's currency; paying is decided per payment.
- **Why:** avoids showing tokens the user cannot pay with, avoids hardcoded lists, and keeps provider roles clean (CoinGecko market data, RPC chain data, Jupiter routing only).
- **Currency:** the account's preferred currency is the default; the caller may pass `currency` (NGN, USD, EUR) to override. Superseded by D-23 (the original text said no stored preference existed).
- **Transfer fee:** conditional acceptance with conservative net output scaling, documented as unverified live.

## D-21: Invoice input is calculated by a bounded ExactIn requote (2026-12-29)
Context: Jupiter `/order` is ExactIn only and cannot guarantee an output. Decision: for invoices the server estimates the input from fresh CoinGecko data, quotes ExactIn, and requotes from the measured shortfall ratio at most 3 times (4 quotes, 25 s budget), stopping as soon as expected USDC meets the minimum acceptable settlement or the input exceeds the spendable balance. The target is the minimum, not the nominal amount; both are shown. No fixed percentage buffer, no unbounded loop, slippage left to Jupiter RTSE. Consequence: sufficiency is a quote time check, so a fill at the slippage threshold can still be Underpaid. Alternatives rejected: a blind buffer (overpays or underpays without evidence) and any ExactOut emulation (not documented).

## D-22: Camera QR scanner uses getUserMedia, native BarcodeDetector where supported, jsQR otherwise (2026-12-11)
- **Choice:** `getUserMedia` for the stream. Decoding uses the native `BarcodeDetector` only when `BarcodeDetector.getSupportedFormats()` includes `qr_code`; every other browser decodes canvas frames with `jsqr` 1.4.0 (exact version, Apache-2.0, pure JavaScript, no dependencies, no WASM, no worker).
- **Evidence (fetched, not recalled):** MDN's BarcodeDetector page ([link](https://developer.mozilla.org/en-US/docs/Web/API/BarcodeDetector), fetched 2026-12-11) labels it "Limited availability", not Baseline, experimental and secure-context only, so it cannot be the only path. npm registry (`registry.npmjs.org/jsqr`): `latest` 1.4.0, published 2021-04-24, license Apache-2.0, unpacked size about 280 kB (loaded lazily, only when the scanner opens, and only where native detection is missing), no runtime dependencies, about 9.2M weekly downloads (checkpoint 1 evaluation). Other candidates from that evaluation: `barcode-detector` 3.2.6 and `zxing-wasm` 3.1.9 (both published 2026-12-11, MIT, WASM based), `@zxing/browser` 0.2.1 (2026-07), `qr-scanner` 1.4.2 (2022-11, worker).
- **Why jsqr despite no release since 2021:** QR decoding is a finished algorithm and the package has no dependencies, so staleness carries little supply-chain or compatibility risk. The maintained alternatives need WASM, which means `wasm-unsafe-eval` in `script-src` (weakening the nonce-only policy) and a hosted asset, or a worker. jsqr needs no CSP change. It is QR only and runs on the main thread at 640 px with 250 ms spacing. Trade-off accepted: slower and less tolerant of blur than ZXing. Revisit if field testing shows poor read rates; the `FrameSource` seam isolates the decoder to `src/features/scanner/frame-source.ts`.
- **Accepted payloads:** only `https://<app origin>/i/<invoice reference>` and `/u/<username>` (and, for manual entry only, a bare invoice reference or username). Query strings, fragments, credentials, other origins, other schemes, percent escapes, dot segments and non-ASCII are rejected. The payload yields a reference or username and nothing else. Nothing is auto-opened.
- **Routing:** invoice goes to `/i/<reference>` (authenticated: full checkout, signed out: guest USDC or login/signup returning to the invoice). Personal goes to `/app/pay?to=<username>` when signed in, else `/login?next=...` through `return-to.ts`. A personal code is never treated as a guest invoice. Expired, cancelled, paid, unknown and duplicate invoices are decided by the backend on `/i/<reference>` (uniform unavailable page).
- **Camera policy:** `Permissions-Policy: camera=(self)` (was `camera=()`), CSP `media-src 'self' blob:`. No worker or WASM directives.

## D-23: Preferred currency is stored on the account (2026-12-30)
- **Choice:** `profiles.preferred_currency` (NGN, USD or EUR, default USD for every account). It is read and written only through service role functions `get_preferred_currency` and `set_preferred_currency` (the column is not in the authenticated update grant), exposed as `GET` and `PATCH /api/account/preferences` and a selector in settings. The browser `localStorage` copy was removed.
- **Where it applies:** the default invoice currency, the Normal Pay amount field, token portfolio and search values, the dashboard received total, sales totals and activity. USDC amounts stay exact and primary. Values in the preferred currency are labelled estimates, never settlement amounts.
- **Why:** one value per person across devices, and the server can price and format without a client parameter. The allowed list mirrors `FIAT` in `src/lib/market/fx.ts`; a test keeps SQL and TypeScript in step. Migration `20261230000000_preferred_currency.sql`.
- **Rejected:** keeping it in the browser (differs per device, unavailable to server rendered pages).

## D-24: Signed in payers pay USDC directly, no swap (2026-12-30)
- **Choice:** when a signed in payer picks USDC for a username payment or an invoice, Paydeck builds the same direct SPL `TransferChecked` that guests use (`src/lib/payments/direct-usdc.ts`, router `direct_usdc`). No Jupiter, no market, route, liquidity or price impact check. An invoice is paid in full (the invoice USDC amount, not the lower minimum).
- **Why:** USDC to USDC needs no route, and a swap would add fee and risk for nothing. Verification, idempotency and finality are unchanged: the finalized transaction is still verified independently before anything is marked paid.
- **Eligibility:** `/api/tokens/eligibility` answers USDC with a balance check only.

## D-25: Swap underpayment protection by worst case sizing (2026-12-30)
- **Choice:** an invoice swap is sized so that the worst case output after slippage still meets the invoice minimum, not the quoted `outAmount`. Worst case is the lower of Jupiter's `otherAmountThreshold` and `outAmount - ceil(outAmount * slippageBps / 10000)`. If neither is present the order is refused (`422 quote_unprotected`).
- **Why:** D-21 judged sufficiency on the quote, so a fill at the slippage threshold could still be Underpaid. Sizing on the worst case closes that gap at the cost of a slightly larger input (the surplus is overpayment, which settles as Paid with the excess recorded).
- **Unchanged:** at most 4 quotes and a 25 second budget; no ExactOut emulation.
- **Not verified:** live Jupiter responses (field presence and values).

## D-26: Token-2022 transfer fee tokens, flag `TOKEN_2022_TRANSFER_FEE_SUPPORT`, default OFF (2026-12-30)
- **Choice:** one server setting, `TOKEN_2022_TRANSFER_FEE_SUPPORT` (`true` or `false`, unset or empty means off, anything else is a configuration error). Off: a token with a `transferFeeConfig` is rejected as unsupported everywhere (portfolio, search, eligibility, order creation). On: the fee is read from the mint and added on top of the amount sent so the intended amount reaches the swap. Plain pay uses the gross amount for the net; invoices size the gross amount in the quote loop with the output scaled by `(gross - fee) / gross`. The fee is shown as a separate row.
- **Epoch handling:** the higher of the old and new schedule, with the maximum fee cap, when the schedule changes within one epoch.
- **Why default off:** it is not known whether Jupiter's quote already includes the transfer fee. The add-on is conservative either way (the payer may overpay by the fee if the quote already includes it), but it must be confirmed live before it is offered.
- **Required live step:** MAINNET_ACCEPTANCE.md, step on a real transfer fee token. Enable the flag only after it passes. If the quote already includes the fee, the add-on must be skipped for that token. A code follow-up is needed for that skip, because only the single flag exists and there is no per token switch.

## D-27: Portfolio pricing in batches, top 50, 300 mint ceiling, no cache (2026-12-30)
- **Choice:** the portfolio prices mints in batches: `token_price` up to 100 addresses per call, `tokens/multi` up to 50 per call (identity only for mints that need it). At most 300 mints are priced per load. Tokens are ranked by fiat value, the top 50 are shown and the rest sit behind "show more". Mint address search is per mint and still finds any token.
- **No cache:** no new portfolio price cache was added. Payment checks fetch fresh data, so a cache would not shorten them.
- **Why:** one request per mint does not scale to wallets with many token accounts and burns the CoinGecko quota. Limits are from the CoinGecko docs; credit accounting for multi address calls is not verified.

## D-28: Public invoice payment-order rate limit (2026-12-30)
- **Choice:** `POST /api/public/invoices/:reference/payment-order` is limited per caller (trusted IP hash, and the payer wallet when sent) and per invoice, in the shared Postgres store, in 60 second fixed windows. Defaults 10 per caller and 120 per invoice per minute; env `PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN` and `PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN` (integer 1 to 10000, invalid values use the default, never unlimited). A denied request gets `429` with `Retry-After`.
- **Only requests that pass the cheap pre-checks count.** Unknown, expired, cancelled and paid invoices and invalid bodies are rejected before counting and only touch a separate generous flood bucket (60 per IP per minute), so they cannot use up a real payer's allowance. The IP bucket is skipped when no trusted IP is known.
- **Why:** the guest order path reads the chain over RPC. The limit protects the RPC quota and stops one invoice link from being used to hammer it.

## D-29: Execute returns 401 when there are no credentials (2026-12-30)
- **Choice:** `POST /api/payments/execute` answers `401` before any lookup when the request has no session and no guest proof. The guest proof is the `guestWallet` body field (wallet address string). Credentials that are present but do not match the payment get the uniform `404` from the service, so existence of a payment reference is never revealed to a caller who proved nothing.
- **Also:** the replace wallet stash in the browser is bound to the signed in user (`ownerId`), so another account on the same browser cannot reuse it.

## D-30: SOL network fee check before a direct USDC payment (2026-12-30)
- **Choice:** before returning a direct USDC transaction, the server requires the payer SOL balance to cover the network fee (`getFeeForMessage`) plus the rent of any recipient token account that must be created (`getMinimumBalanceForRentExemption(165)`) plus a safety margin of 10,000 lamports. Short: `422 insufficient_sol` with the message "You need about X SOL for network fees. Add SOL to your wallet and try again." A swap order maps Jupiter's own insufficient SOL error code to the same `insufficient_sol`.
- **Why:** a transaction that cannot pay its fee fails after signing and leaves the payer guessing. This is a quote time check, not a guarantee.

## D-31: Landing page scanner removed (2026-12-30)
- **Choice:** the public landing page has no scanner and requests no camera. Signed out visitors scan an invoice QR with the phone's own camera app, which opens `/i/<reference>`. The in-app scanner stays on the account home and `/app/pay`. A signed in visitor who opens the login page is forwarded to the app.
- **Why:** the landing page should not carry camera code or ask for camera access, and an invoice scan always ends on the invoice page anyway. Amends D-22 (which mounted the scanner on `/`).

## D-32: Payment Request removal migration: duplicate stop, never-submitted attempts deleted, edited in place (2026-12-30)
- **Choice:** `20261229000000_remove_payment_requests.sql` first checks that no invoice has more than one confirmed payment and stops with error `23505` listing the invoice references if one does, with nothing changed. It then deletes the removed requests and only the payment attempts that belonged to them and never reached the chain (`initiated`, `awaiting_signature`, `failed`, `expired`, no transaction signature, no refund, no review decision), with their events, in one `DO` block so the append-only trigger can never stay disabled. Every other payment (`submitted`, `confirming`, `requires_review`, confirmed, signed, refunded or reviewed) is kept and only loses the request reference. Payment records are never deleted or rewritten to resolve a duplicate: a person reviews them.
- **Edited in place, not a new migration.** The file had not been applied to any hosted environment, so the checks and the delete were added to the same file instead of adding a third file. Consequence: any database where the earlier version already ran must NOT re-run it (see SUPABASE_RUNBOOK.md for how to verify). Preferred currency is a separate new file, `20261230000000_preferred_currency.sql`, applied after it.

## D-33: Review fixes for the approved decisions phase (2026-12-30)
- **Public order limiter:** the per IP bucket is charged first and the per invoice backstop only when the caller is allowed, so a caller over its own limit cannot use up other payers' allowance. The per wallet bucket is removed: a wallet address is public and unauthenticated, so any wallet keyed bucket lets a third party lock a payer out. Amends D-28.
- **Unknown client IP:** accepted. The IP bucket is skipped (so unrelated payers do not throttle each other) and only the invoice backstop applies. Production must set `ADMIN_TRUSTED_PROXY_HOPS`. No coarse shared bucket was added because it would let one caller block everyone when the proxy setup is wrong.
- **Orders open at deploy:** a legacy guest order replay returns `409 order_outdated`. A swap order without `worstCaseUsdcBaseUnits` is refused at execute with `order_insufficient` (nothing sent), accepted for the short in flight window and documented in the runbook.
- **Guest proof:** `guestWallet` is not authentication, see SECURITY.md.
- **Batch pricing assumptions (not fixed):** the 100 and 50 address caps and one credit per call cannot be verified without the live plan, and no cache or cooldown was added (YAGNI until credits are measured). Verification stays in MAINNET_ACCEPTANCE.md; the per user `tokenList` rate limit bounds the cost.

## D-34: Token search by name and symbol, inactive rows (2027-01-05)
- **Endpoint:** CoinGecko `/onchain/search/pools` for Solana discovery. It returns mints, names, symbols, logos, liquidity and volume in one call. `/search` and `/coins/list` were rejected because they identify coins rather than Solana pools with liquidity. Details and unverified items are in COINGECKO_INTEGRATION.md.
- **Provider split unchanged:** CoinGecko for discovery, identity, logos and prices, RPC for balances, decimals and mint state, Jupiter never for search or metadata.
- **Inactive rows:** tokens not held, held below the amount owed, or with a known server reason are listed but not selectable. Search results are display data. Route executability and the full eligibility check still run when a row is chosen and again at order creation.
- **Rate limits:** per user (existing) plus per client address (`token-search-ip`), skipped for an unknown address as in D-33.
- **Unverified:** live CoinGecko behavior, credit cost and plan rate limits (no credentials in the sandbox). The UI was not tested in a browser.

## D-35: Combined Amount box, token pill and modal (2027-01-06)
- **One box:** amount and token live together. The token list moves into a modal opened from a pill, so the page no longer lists tokens before the amount is known.
- **Default USDC:** the pill starts on USDC (a direct transfer). Review payment is active once the amount is valid and the selected token passes the server eligibility check.
- **Amount change:** if a chosen token can no longer cover a changed amount, the pill reverts to USDC and is checked again, instead of keeping an invalid choice. Chosen over leaving the token selected and only disabling Review because it is simpler and never shows a stale selection.
- **Eligibility timing:** the check runs after the modal closes (debounced, aborted when stale), not before the choice. A rejection shows its reason under the box and keeps Review disabled.
- **USDC sizing:** USDC needs exactly the entered USDC amount, with no slippage buffer. Other tokens keep the buffered estimate. This also fixes USDC rows being greyed out when the balance was within the buffer.
- **Token amount:** the editable token field is removed. The computed input amount is sent as before and shown as "You send" in the review. Server calculation and validation are unchanged.
- **No MAX chip:** omitted by decision for this change. It can be added later without changing the rules above.
- **Unverified:** layout, focus trap and mobile sheet behavior in a real browser (no DOM test environment).

## D-36: Embedded wallets with Openfort (2027-01-10)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- **Revision by user decision:** the earlier exclusion of app-generated wallets (PRODUCT_REQUIREMENTS "Out of scope", AGENTS.md) is revised. A person can choose a wallet created for them. Paydeck still never sees or stores a private key.
- **Provider:** Openfort only for the embedded option. Connecting an existing wallet stays as before. The account still has one verified wallet, and the unique wallet rules are unchanged.
- **Privy evaluated and set aside:** Privy was built first (branch `embedded-wallets`, left unmerged). Its "use your own login" (JWT based auth) requires the Scale plan. Openfort supports Supabase login (third party auth) on its free plan, so Openfort replaces it. No Privy package, variable, CSP host or text is in the merged code.
- **Onboarding:** two equal secondary buttons, "Create a wallet", then "OR", then "Connect my wallet". Shown only when the feature is configured and the database can store the wallet kind. Personal and Merchant accounts can use either.
- **Lazy and gated:** the Openfort SDK is loaded by dynamic import only for an embedded account or a person who clicked Create a wallet. With the Openfort variables unset or migration `20261231000000` not applied, the feature is hidden and inert and no Openfort host is in the Content Security Policy.
- **Replacement:** replacing a wallet (either kind) warns that funds stay in the old wallet and must be moved first. The replace route takes `newWalletKind`.
- **Login:** no second login. Openfort third party auth with Supabase (`ThirdPartyOAuthProvider.SUPABASE`, token from the Supabase session). `connectOnLogin` is false.
- **Recovery:** passkey by default. Password is the fallback (PRF unsupported, or chosen by the person after another failure). Automatic recovery is not used because its root of trust is the auth token Paydeck's server controls. The 48 hour Paydeck recovery stays for external wallets only.
- **Binding:** SIWS signature check, `wallet_kind = 'embedded'`. Paydeck has no Openfort server credential, so it cannot confirm the address with Openfort. The signature proves key control and a false marking only changes the owner's own signer.
- **Hidden UI:** the Openfort prebuilt UI is never used (source scan test). The SDK modal is mounted by the provider but never opened, verified by scan only.
- **Fees and limits:** no fee sponsorship, no spending limits, users pay network fees. Openfort free plan 2,000 operations a month with a hard 402 stop, accepted by the user. A 402 or 429 shows a fixed message with no fallback signer.
- **Deposit and export:** a Deposit screen with QR. Export key returns the key to the page code in the browser (shown 30 seconds after a Reveal step, see D-42, never sent to the server). This exposure is stated in SECURITY.md.
- **Setup and CSP:** no Openfort secret key. CSP hosts only when enabled. Allowed origins must be set in the Openfort dashboard.
- **Unverified:** nothing ran with a real Openfort project (TESTING.md).

## D-39: Sign-only embedded signing and server submitted embedded refunds (2027-01-11)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- Paydeck builds every transaction on the server. The browser only signs the message bytes and the signature is checked against the address and placed in the existing transaction. The message and other signature slots are left unchanged, so partially signed JupiterZ orders still work. All payment flows share the one Checkout path.
- Alternative rejected: let the Openfort SDK build and send transactions. It would bypass Paydeck's server side amounts, fee and refund rules.
- Embedded refunds: `POST /api/refunds/[reference]/submit-signed` accepts only a transaction whose message equals one of two messages rebuilt from the stored refund, with exactly one valid merchant signature. The server records the signature, submits through the server RPC and verification on finalized data decides. External wallets keep sign and send plus `/verify`.
- Trade-off: a failed send leaves the refund submitted until reconciliation fails it after blockhash expiry.

## D-40: Paydeck passkey check at Send, without a WebAuthn library (2027-01-11)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- **What:** optional, off by default, embedded wallets only. A WebAuthn assertion verified on the server is required at `POST /api/payments/execute` and `POST /api/refunds/[reference]/submit-signed`. It protects the Send action in Paydeck, not the key, and is separate from Openfort's recovery passkey.
- **No library:** Paydeck stores only the credential id, the SPKI public key and the counter, never uses attestation, and supports two algorithms (ES256, RS256) that Node crypto verifies directly. This avoids a CBOR and X.509 dependency tree.
- **Trade-off:** registration trusts the public key reported by the browser (`getPublicKey`), so browsers without it cannot enable the check. A proof of possession assertion is required before it is switched on, and SQL refuses enabling without a verified credential.
- **Fail closed:** unreadable state for an embedded account gives 503. Before the migration, nothing is enforced.
- **Limitation:** a lost passkey blocks sending from Paydeck and turning the check off. Recovery is Export key, move funds, replace the wallet.
- Migration `20261231010000_passkey_send_check.sql`. rpId is the host of `NEXT_PUBLIC_APP_URL`.

## D-41: Openfort dependency notes (2027-01-11)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- `@openfort/react` 2.2.0 needs peers that the SDK imports even for Solana, so the build fails without them: `wagmi` ^3, `@solana/kit` ^6, `@solana-program/system`, `@solana-program/token`, `@solana/kora`, `@tanstack/react-query`. They load in the lazy chunk only.
- Peer ranges: react >=18.3.1 <20 and react-query >=5.99.2 <6. Paydeck has React 19.3.1, Next 16.5.x and react-query 5.108.x. `@solana/kit` ^6 coexists with Paydeck's `@solana/addresses` ^8.6.0 as separate nested copies.
- A `package.json` override pins `ws` to ^8.23.1 under `@ethersproject/providers`. It cleared a high severity ws advisory (GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p, GHSA-37g9-w4hg-h9qr) that npm audit reported as unfixable.
- `npm audit --omit=dev`: 10 low findings, all through `@ethersproject/*` to `elliptic` (GHSA-848j-6mx2-7j84, no fix available). 0 moderate, 0 high, 0 critical.


## D-37: Address recipients, Recipient gets, QR addresses and Solana Pay transfers (2027-01-10)
- **Revision by user decision:** the earlier exclusion of Solana Pay and of QR codes carrying a raw address is revised for the scanner only. Paydeck's own QR codes still encode application URLs.
- **Address recipients in Normal Pay:** the payer can enter a username or a Solana address. An address is checked server side (`POST /api/recipients/resolve`, signed 10 minute `adr_` reference): allowed if the account does not exist or is System owned and not executable, refused for programs, token accounts, mints and any other owner. It fails closed (503) on RPC error and is checked again at order creation. Own wallet is refused. UI states that transfers to an address cannot be reversed.
- **Recipient gets:** `send_as_is` (default, the recipient gets the exact token the payer chose by direct transfer) or `convert_usdc` (swap to USDC through Jupiter). Chosen per account in Settings, stored in `profiles.recipient_gets_default`. Invoices and USDC payments ignore it, invoices are always USDC.
- **QR scanner:** accepts a plain address and Solana Pay **transfer** requests only. Transaction requests are refused. References are added as read-only keys and the memo as a Memo program instruction placed first.
- **Not verified:** the Solana Pay spec site (docs.solanapay.com) was unreachable from the sandbox, so memo ordering and other spec details are from memory. **To verify** against the spec and a real wallet.

## D-38: Send as is accounting (2027-01-10)
- **Fix:** for Send as is, `payments.output_usdc_value` holds token base units, not USDC (the column name is historical). `merchant_sales` and the activity and admin review functions now return `output_mint`, exclude Send as is from USDC totals and count them in `sent_as_is_payments`. The UI formats the amount by its token.
- **Refunds:** the app layer refuses refunds for a non-USDC `output_mint`.
- **Refund rule in SQL:** `create_refund` also refuses a Send as is (`direct_token`) payment, as defense in depth next to the app check. The same migration file carries it.

## D-42: Export key keeps Paydeck's own screen with a Reveal step (2027-01-12)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- **Question:** does Openfort offer an export screen that shows the key inside its own iframe so Paydeck's page code never sees it?
- **Evidence:** the docs page `wallet/actions/export-key` says `exportPrivateKey` returns `privateKey` to the calling code. In `@openfort/react` 2.2.0, `useUI().openExportKey` opens the `EXPORT_KEY` route, whose component (`build/components/Pages/ExportKey/index.js`) calls `exportPrivateKey()` from `useSolanaEmbeddedWallet`, keeps the key in React state and renders it in the host page DOM (not an iframe). It also exports on mount, before its 5 second hold button is used. The modal is reached through Profile and has back navigation into the other screens (Send, Receive, Deposit), and using it needs `useUI`, which the source scan forbids.
- **Decision:** not isolated, so not used. Send and Add funds stay hidden. Paydeck keeps its own panel with a Reveal step: key absent until Reveal, cleared on Hide, hidden tab, unmount and after 30 seconds. Fresh passkey confirmation (Paydeck check) right before the export when it is on; Openfort verification runs in the export itself.
- **Trade-off:** the page code still sees the key for up to 30 seconds. The confirmation endpoint reuses the `enable` purpose to avoid a migration change. A script already running in the page could skip the browser steps, since Openfort gives the key to the page in any case.

## D-43: Email confirmed reset of the passkey check, 48 hour wait (2027-01-12)
- **Status: superseded by D-50.** Removed from the app. The text below is kept as history.
- **Problem:** if the passkey is lost, the owner cannot turn the check off (that needs a passkey assertion). A stolen session alone must not be able to remove the protection either.
- **Decision:** the owner asks for a reset while signed in with a fresh sign in (15 minutes), proves access to the registered email with a one time code (same code route pattern and limits as wallet recovery, but its own single use proof table), and the check turns off after 48 hours. The check stays on and enforced during the wait. The owner can cancel at any time. Security emails go out on request and on completion and report `not_configured` honestly. One pending reset per account (unique partial index plus an advisory lock). Completion turns the check off and deletes the passkey credentials, writes audit rows and changes nothing else. It is re-checked atomically in SQL under the request row lock, so concurrent completions, or a completion racing a cancel, have one winner.
- **Who completes:** the existing daily recovery sweep (`/api/internal/wallet-recovery/complete`, Vercel cron `30 4 * * *`, same bearer secret) also completes due resets, so no workflow or cron change is needed. Opening Settings also completes a due reset (`GET /api/passkey/reset/state`).
- **Stale request guard:** if the check was changed after the request (turned off, or turned off and set up again), the reset ends as `superseded` and does not touch the newer setup.
- **Fail safe:** before migration `20261231020000_passkey_reset.sql` is applied, every reset route answers 404 or `available: false`, and the sweep reports nothing extra.
- **Trade-off:** someone with the email inbox and a fresh sign in can still start a reset, but the owner gets an email and has 48 hours (plus up to 24 hours of sweep delay) to cancel.
- **Multiple passkeys:** the schema already allows up to 3 credentials per account (`passkey_add_credential`). Registering a second one is a small addition (the register and enable routes handle one at a time). It is not added.

## D-44: Phantom guard instructions are accepted on direct transfers only (2027-01-13)
- **Problem:** a signed in payer using Phantom saw "This transaction does not belong to the order." after approving a Send as is SOL payment. Nothing was sent. The execute route requires the signed message to equal the ordered message byte for byte.
- **Evidence:** the checks that can return that error are the request id check, the exact message bytes check and the payer signature check. The request id and reference Paydeck submits always come from the same order response (Wallet Standard path in `checkout.tsx`, deeplink path in `preparePayment` then `completePayment`), so the id check does not fail in either path. Phantom documents that a submitted transaction "may be augmented with Lighthouse assertion instructions before being submitted" and that "the transaction onchain will be different from what you originally submitted" (docs.phantom.com/developer-powertools/lighthouse). Adding an instruction changes the account keys, the header and the instruction indexes, so the signed message bytes differ from the ordered bytes. Phantom's docs do not name a compute budget instruction as the trigger, so adding one would not prevent it. Phantom's own recipe says to keep the wallet-returned message unchanged after signing.
- **Decision:** exact bytes stay the rule. For direct transfers (`direct_usdc` and `direct_token` routers) only, a signed message is also accepted when `compareOrderedMessage` proves all of: same version, blockhash, fee payer and signer list, no address lookup tables, every ordered instruction present unchanged (program, accounts with flags, data) and in order, and every other instruction calls the Lighthouse program (`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`) with accounts that either keep their ordered flags or are new read-only non-signers. The allowlist is Lighthouse only because it is the only addition a wallet doc names. Jupiter swap orders stay exact.
- **Why this is safe:** the payer still signs the full message that Paydeck broadcasts, the recipient, amounts and signers are fixed by the ordered instructions, and an added instruction cannot move funds or write a new account. Settlement still depends on independent verification of the finalized transaction (balance deltas), unchanged.
- **Diagnostics:** the server logs `execute_order_binding` with `check` (`request_id`, `message_bytes` or `signer_missing`), the router, and for a message difference a summary of counts and program ids. No transaction data, amounts or signatures are logged. Accepted additions log `execute_wallet_additions_accepted`.
- **User text:** a request id mismatch shows "This payment was updated. Review it again before sending." A message or signer problem shows "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again." Nothing is resubmitted automatically.
- **Not changed:** the phone return flow still creates its own order (the review order is left to expire) and signs and submits only that order. It is not the cause of the error. Showing the return flow's own order for review before approval is a separate change.
- **Unverified:** behaviour on a real phone or real Phantom. Solflare's docs were not found to describe any added instructions. Whether Phantom adds Lighthouse to this exact transfer depends on its own risk checks.

## D-45: Wallet added Lighthouse checks are accepted on aggregator swaps, with the same bar (2027-01-14)
- **Problem:** after D-44 a payer using Phantom with Convert to USDC still saw "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again." Jupiter swaps were kept exact, and Phantom documents no way to opt out of Lighthouse additions.
- **Jupiter docs (read 2027-01-14):** the `/execute` reference says it executes "a signed transaction from `/order`" and handles landing. Neither the order-and-execute guide nor the `/execute` reference says whether a message that differs from the order transaction is accepted. They list error `-3` "Invalid message bytes" and `-2` "Invalid signed transaction", which suggests the message is checked. The docs say JupiterZ (RFQ) routes need the market maker to sign after the taker. So acceptance is unknown for aggregators and a modified message cannot land on JupiterZ.
- **Decision:** `compareOrderedMessage` now handles v0 messages with address lookup tables. Required: same version, blockhash, fee payer and signer list, lookup table entries identical (table address, writable and readonly indexes, same order), every ordered instruction present unchanged and in order, extra instructions only from the Lighthouse program using accounts that keep their ordered flags or are new read-only non-signer static keys. Accounts loaded from a table are compared as `table:index`, not as flat indexes, because appended static keys shift every loaded index. An added instruction may not load an account from a table that the order did not already use. Applies to direct transfers (D-44) and to swaps routed by metis, dflow and okx.
- **Submission:** a modified aggregator swap must carry every required signature. It is sent to `/execute` first. If `/execute` refuses without sending (rejected, or a not sent code), the identical signed bytes are sent once through the server RPC (`sendTransaction`). Same transaction and signature, so not a second payment. A timeout or ambiguous `/execute` answer is never resent: the chain decides in reconcile. An RPC error on the fallback is ambiguous too and is not retried. Nothing is built or signed automatically. The path (`rpc`, `execute`, `execute_then_rpc`) is stored in `payments.execute_evidence.submissionPath` and logged.
- **JupiterZ:** a modified message is refused with "Your wallet added extra checks this route does not allow. Try again; Paydeck will pick a different route." and the payment stays `awaiting_signature`. The payer is noted for 10 minutes in server memory and the next order for that payer sends `excludeRouters=jupiterz`. The Jupiter routing matrix lists `excludeRouters: jupiterz` as leaving metis, dflow and okx eligible, and it changes no fee, slippage, receiver or validation rule. The note is per server instance, so a retry on another instance can get JupiterZ again and is refused again. It is never a safety control.
- **Unchanged:** verification (finalized balance deltas), reconcile, invoice worst-case sizing before submission, and the rule that a transaction that fails on chain (including a failed Lighthouse assertion) is `failed`, never paid, and never retried automatically.
- **Logs:** `execute_wallet_additions_accepted` now includes `router` and `submissionPath`. `execute_wallet_additions_refused` (JupiterZ) and `execute_refused_modified_swap` (code from Jupiter) carry no secrets or transaction data.
- **Unverified:** a real Phantom swap, live Jupiter `/execute` behaviour with a modified message, and live RPC landing of such a transaction.

## D-46: Wallet signing hardening across wallets and platforms (2027-01-15)
- **Problem:** Phantom Lighthouse (D-44, D-45) showed that a wallet can change what it returns after the user approves. The question was whether other wallets and platforms (extension, in-app browser, mobile deeplink, embedded) can do the same, and whether other flows break. Research and code review are in WALLET_SIGNING_AUDIT.md.
- **ComputeBudget accepted within caps:** Phantom documents that it adds `SetComputeUnitLimit` and `SetComputeUnitPrice` to dapp transactions that have none, on every platform. `compareOrderedMessage` accepts a wallet added or changed limit and price instruction (no accounts, exact data length, at most one of each) on direct transfers and aggregator swaps when the limit is at most 1,400,000 units and limit times price is at most 5,000,000 lamports (0.005 SOL). The caps apply only when the signed budget differs from the ordered one, so a budget the order itself carried (for example a Jupiter priority fee) is never refused for its size. Jupiter's typical order fee was not measured against the cap. Heap frame, loaded accounts data size, malformed data and any other added program are refused. Every ordered instruction must stay present, unchanged and in order. JupiterZ still refuses every change.
- **Paydeck adds no ComputeBudget of its own.** Direct transfers stay without budget instructions so Phantom can apply its own. Adding ours would stop Phantom's fee logic (it skips transactions that already have one) and would change the ordered bytes.
- **Blockhash replacement stays refused.** No documented wallet does it, and the blockhash bounds how long a signed order can be sent. A replaced blockhash would let a signed transaction live longer than the order. The refusal says nothing was sent and nothing was charged. An external refund with a different blockhash goes to review (balances are still checked on chain).
- **SIWS off-chain header accepted for the exact same text:** the Wallet Standard says a wallet may prefix or modify the message it signs. The client now sends the wallet's `signedMessage` with the signature. The server accepts a signature over the exact message text, or over that text wrapped in the Solana off-chain message header (full version 0 layout only; the short layout without an application domain is not accepted because no wallet is known to produce it), after checking the wrapped bytes contain exactly the server built text and exactly the signing address as the only signer. Deeplink wallets return only a signature, so when no `signedMessage` is sent the server and the deeplink return handler also try one canonical wrapped form (zero application domain, format 0, one signer). The signature must still verify over that exact text. Domain, nonce, expiry, purpose and address binding are unchanged. Lost wallet recovery stores the wrapped bytes so completion verifies the same bytes. Embedded link proofs stay exact.
- **Refusal logging:** every refusal logs `wallet_signing_refused` with the client supplied wallet name, platform (`extension`, `in-app`, `deeplink`, `embedded`), flow and failed rule. The wallet name and platform are untrusted, used for diagnostics only and never for a decision. Control and format characters are stripped from the wallet name before logging. No keys, addresses, amounts or transaction data are logged.
- **Failure safety:** a refused signed transaction sends nothing and the message says nothing was charged. A wallet reported signature is recorded and reconciled from chain. A transaction that fails on chain (including a failed wallet assertion) is `failed` with a reason, never resubmitted, never rebuilt and never paid twice.
- **SIWS_DOMAIN:** Phantom rejects a SIWS message whose domain is not the page host including port. `SIWS_DOMAIN` must be that bare host. A preview URL needs its own value.
- **Version 1 transactions:** still refused by the parser. Paydeck requests v0.
- **Honest limitation:** behavior a wallet vendor has not documented cannot be guaranteed. Solflare, Backpack and Jupiter Wallet docs are silent on added instructions, fee injection, blockhash or version changes. Trust Wallet documentation could not be reached (`developer.trustwallet.com` redirects to the marketing site, `docs.trustwallet.com` does not resolve). Paydeck handles the documented cases and refuses the rest safely, which can still block a payment, but never sends anything other than what the server ordered and accepted. Wallets can change without notice.
- **Unverified:** no real wallet or device was used for D-46. Phantom Convert after D-45 is not live tested. Only Phantom Send as is with SOL, with Lighthouse, was confirmed live by the user.

## D-47: Messages are compared by effect, with lookup tables resolved to real addresses (2027-01-16)
- **Problem:** a user paid Convert to USDC (SOL to USDC, router metis) in Phantom's in-app browser and Paydeck refused the signed transaction with rule `lookup_tables`. The log said the lookup tables differed and the signed message had 10 instructions against 8 ordered. Phantom recompiled the v0 message when it added its instructions, which changes how accounts are packed (tables, indexes, accounts moved between static keys and tables). D-45 required identical lookup table entries and compared loaded accounts as `table:index`, so any repacking was refused even when every ordered instruction was unchanged.
- **Decision:** `compareOrderedMessage` resolves the ordered and the signed message to full account lists of real addresses with signer and writable flags (static keys, then writable then read-only entries loaded from each referenced table). Tables may now differ between the two messages (added, removed, reordered, accounts moved between static keys and tables) as long as the resolved result passes every rule: same version, blockhash, fee payer and signer set; every ordered instruction present, in order, with the same program address, data, ordered account addresses and flags; no account of the signed message (instruction accounts or not) gained a signer or writable flag it did not have in the ordered message; additions only from the allowlist (Lighthouse, and ComputeBudget limit and price within the D-46 caps, once each), referencing only accounts that are read-only non-signers or already in the ordered message with the same flags. An addition may now load a new read-only account from a table. A message that lists one address twice is refused. A message that differs only in packing, with an identical effect, is accepted as a modified message (logged as `repack_only`) and follows the same submission rules as other modified messages. JupiterZ still refuses every modification. Direct transfers use the same code path and work if a wallet introduces a table.
- **Where table contents come from:** the server reads each referenced table through its own Solana RPC (`getAccountInfo`, confirmed commitment, owner must be the Address Lookup Table program, type 1, 56 byte header then 32 byte addresses), once per table for the request, in parallel. Nothing is taken from the client. Tables only grow, so an index keeps its address. The RPC fallback rules are unchanged. A table that cannot be fetched or parsed, an RPC error, or an index out of range refuses the message with rule `lookup_table_unresolved`. Nothing is sent and the message says nothing was charged. Identical bytes need no fetch.
- **ATA entry in the logged programs:** the Associated Token Account program in the signed list is most likely one of Jupiter's own ordered instructions. Jupiter's transaction structure (compute budget, setup, swap, cleanup) puts an idempotent create of the output token account in setup, and for SOL to USDC it also wraps SOL. The log's signed programs started with two ComputeBudget instructions followed by the ATA program, which matches Jupiter's order. The code does not rely on this: an ordered ATA instruction must match exactly like any ordered instruction, and an ATA creation that a wallet added is not on the allowlist and is refused (`program_not_allowed`). Not confirmed against the actual order bytes, which were not logged.
- **Logs:** the diff names the failed rule at the resolved level (for example `instruction 3 account 5 flag changed`, `account 5 address changed`, `added program ATok.. not allowed`, `account XXXX.. became writable`, `lookup table XXXX.. unresolved`). Accounts and tables appear truncated to four characters. Program ids of the signed instructions are still listed as before. No amounts or data.
- **Unchanged:** verification after submission, Jupiter order logic, provider boundaries, eligibility, the submission path for modified swaps and the ComputeBudget caps.
- **Unverified:** a real Phantom Convert transaction after this change. The Phantom repack is inferred from the log, not observed byte for byte. Live RPC reads of real lookup tables.

## D-48: Skip JupiterZ from the start for Phantom (2027-01-17)
- **Problem:** Phantom documents adding Lighthouse assertion instructions to transactions. A JupiterZ (RFQ) order is completed with a market maker signature over the quoted message, so a Phantom modified JupiterZ order can never land. D-45 refuses it, and only after a failure excludes jupiterz for that payer for 10 minutes (in memory, best effort). The first Convert to USDC with Phantom therefore often failed once.
- **Decision:** when a Jupiter swap order is requested, the client sends `signingWallet`: the catalog id from `supported-wallets.ts` of the injected Wallet Standard wallet (one injected wallet, or the remembered one when several are injected), the remembered wallet on a phone with no injected wallet (deeplink), or `embedded`. The deeplink return flow sends the id of the wallet it connected. Guest checkout is USDC direct transfer only and sends nothing. The server accepts only a catalog id or `embedded`. For `phantom` it requests the order with `excludeRouters=jupiterz`, leaving metis, dflow and okx eligible (Jupiter documents `excludeRouters`). Other catalog wallets, embedded, a missing value and any unknown value keep all routes.
- **Untrusted input:** the value is a routing hint for the payer's own order. It can only remove one router. It never changes the recipient, receiver, taker, amounts, tolerance, slippage, fees, eligibility or any verification. An invalid value is dropped, not an error. It is not part of the order idempotency hash.
- **Where:** one place, the `getOrder` call in `createOrder` (`src/lib/payments/service.ts`), next to the D-45 exclusion. `src/lib/payments/route-wallet.ts` holds the parsing and the Phantom rule.
- **D-45 fallback kept:** the 10 minute post-failure exclusion still applies to any wallet, including one that sent no wallet id or a wrong one.
- **Log:** `jupiter_route_decision` at info level with `wallet` (catalog id, `embedded` or `unknown`), `jupiterzExcluded` and `reason` (`wallet`, `recent_refusal`, `none`). No addresses, amounts or secrets.
- **Cost:** Phantom orders lose JupiterZ quotes, which can be better priced for some pairs. Only Phantom is skipped because it is the one wallet documented to add instructions. Other wallets are undocumented and keep the D-45 fallback.
- **Unchanged:** verification, message comparison, settlement, tolerance, eligibility and provider boundaries.
- **Unverified:** a live Phantom Convert after this change. With several injected wallets and none remembered, no id is sent and the D-45 fallback applies.

## D-49: Detect the signing wallet at Review and re-quote at Send for Phantom (2027-01-18)
- **Problem:** D-48 could not tell which wallet signs when several extensions are installed and none is remembered. The first Phantom Convert could still hit one failed JupiterZ attempt.
- **Decision (Review):** `Review payment` reads the injected wallets' already authorized accounts (Wallet Standard accounts list, no connect, no popup) and finds those that include the verified address (`src/features/wallet/review-wallet.ts`, `decideSigningWallet`). Exactly one is the signing wallet and is remembered on the device. Otherwise the remembered wallet for the verified address (still installed, or no wallet injected on a phone), otherwise the only injected catalog wallet, otherwise nothing.
- **Decision (server fallback):** with no valid `signingWallet` the order route maps the account's `wallets.wallet_standard_name` to a catalog id (`routingWalletFor`). Same untrusted, narrowing-only treatment as D-48: only Phantom changes the route set. Unknown names give all routes. Embedded stays embedded.
- **Decision (Send):** before any wallet is opened (injected connect, deeplink navigation) the wallet chosen at Review is used when it is still installed and still holds the verified address, otherwise the decision is made again. If it is Phantom and the order's `quote.router` is `jupiterz`, the wallet is not called. A new order is requested with `signingWallet=phantom`, the old order and execute key are dropped, and the new review shows "The quote was updated for your wallet. Review it and press Send." The payer presses Send again. Nothing is signed or submitted automatically. When the signer is only known after connecting, the same check runs before signing. A fresh order that still says `jupiterz` is not re-quoted again (no loop). Guest checkout (USDC direct) is not affected.
- **Data:** the checkout receives the verified address (public) as `verifiedWallet`. `quote.router` was already in the quote returned to the client and is not sensitive.
- **Fallbacks kept:** the D-45 10 minute post-failure exclusion for any wallet.
- **Unchanged:** verification, message comparison, settlement, tolerance, eligibility and provider boundaries. The signer address must still equal the verified wallet.
- **Unverified:** real extensions and Phantom. Some wallets may expose accounts only after a connect, in which case Review sees none and the remembered wallet or the linked name decides.

## D-50: Embedded wallets (Openfort) and the Paydeck passkey check are removed (2027-01-19)
- **Problem:** Openfort live mode requires payment. The free plan only suits testing, and nobody has a Paydeck wallet. The feature was switched off in production (no Openfort keys in Vercel) and was carrying a large dependency tree (10 low severity `npm audit` findings, all through `@openfort/react`), extra code paths in checkout, refunds, Settings and the CSP, and the Paydeck passkey check that only applied to embedded wallets.
- **Decision:** remove Openfort and everything that existed only for it from `main` and the live app. Wallets are connected wallets only (Wallet Standard allowlist, SIWS, deeplinks). Supersedes D-36, D-39, D-40, D-41, D-42 and D-43. D-37 and D-38 (address recipients, Send as is) are unchanged.
- **Removed:** the `@openfort/react` package and the peers added for it (`wagmi`, `@solana/kit`, `@solana-program/system`, `@solana-program/token`, `@solana/kora`, `@tanstack/react-query`), the `ws` override, the Create a wallet and Connect my wallet choice in onboarding, the Deposit page and its Home, Tokens and sidebar entries, Export key and the embedded wallet panel in Settings, the embedded signing branches in checkout and refunds, `POST /api/refunds/[reference]/submit-signed`, `/api/wallet/embedded/*`, the `newWalletKind` replace option and the 403 for embedded wallets in recovery, the routing hint value `embedded` and the `embedded` wallet platform, the Paydeck passkey check at Send (`/api/passkey/**`, enforcement in payment execute, the Settings control, the email reset and its sweep step), their rate limits, audit event types and emails, the Openfort hosts in the CSP and the `NEXT_PUBLIC_OPENFORT_*` variables.
- **Kept:** all database migrations, unchanged and with no new migration. `wallets.wallet_kind`, `replace_wallet_with_kind`, the passkey tables and functions stay in the schema and are unused. `20261231000000_embedded_wallets.sql` also holds the Send as is `profiles.recipient_gets_default` objects, which are in use. Every wallet is treated as external. The 48 hour lost wallet recovery for external wallets, the recovery sweep, payments, Send as is, Solana Pay, invoices, refunds for merchant invoice payments, reconciliation and Admin Review are unchanged.
- **Branches:** `openfort-wallets` and `embedded-wallets` work stays on its branches and is not deleted. It is not on `main`.
- **Reverting:** restore from git history or the `openfort-wallets` branch. Re-enabling needs a paid Openfort plan for live mode.

## D-51: Token prices in NGN and EUR come directly from CoinGecko where it has them (2027-01-20)
- **Problem:** the app priced tokens in USD (onchain endpoint) and converted to NGN or EUR itself with `/exchange_rates` (D-07). CoinGecko also returns a token price directly in a fiat currency.
- **Checked (2027-01-20):** `/simple/supported_vs_currencies` lists `ngn`, `eur` and `usd` (63 currencies). `GET /simple/token_price/solana?contract_addresses=...&vs_currencies=ngn,eur,usd&include_last_updated_at=true&precision=full` answered for USDC and a listed token on the keyless tier with `ngn`, `eur`, `usd` and `last_updated_at`. Docs: up to 515 addresses per request; the keyless tier refused more than one address (400, error 10012). The endpoint only answers tokens CoinGecko lists as a coin (it has a `coingecko_coin_id`). Not verified with the project's key (none was available locally): the plan's address limit, rate limit and credit cost, and the cache cadence (the docs page did not render it).
- **Decision (display only):** `MarketService.attachFiatPrices` asks `/simple/token_price/solana` once per 100 priced mints for NGN and EUR (batch portfolio, text search, and the single mint paths). The result is stored on the snapshot as `fiatPrices` with its own `fiatFetchedAt`. `tokenPriceIn` (`src/lib/market/fx.ts`) returns the direct price when it exists for NGN or EUR and is no older than 5 minutes (the usable window of `freshness.ts`). Holding values, the per token price text and search rows use it.
- **Fallback (per token, CoinGecko data only):** with no direct price (the call failed or was refused, the token is not listed as a coin, or the price is stale) the existing route applies: onchain USD price times the D-07 `/exchange_rates` rate. If neither exists the token is not valued (`rates_unavailable`). No non-CoinGecko source is used and no value is invented. A refused direct request (400 or 404) is not split and retried, so it costs one call. The load fails with the existing pricing error only when `/exchange_rates` is down and no token has a direct price.
- **Not changed (on purpose):** USD display and every USD price stay on the onchain price. Payment amounts, quotes, invoice settlement, the Review and Send math, eligibility and verification still use the onchain USD price, USDC as 1 USD and the D-07 rate. Reasons: the payment settles in USDC, the quote math must stay in one consistent unit, and the direct price is a global exchange average that can differ from the DEX pool price the swap actually gets. Received amounts and invoice estimates in NGN or EUR still use `/exchange_rates`.
- **Cost and risk:** one extra CoinGecko call per portfolio or search load. For a thin token the displayed NGN value can differ a little from the amount the payment flow computes from the pool price. `last_updated_at` is not used; `fetched_at` is ours, as for the other endpoints.
