# API Contracts (Logical Contract Baseline)

These contracts describe behavior and data semantics. Exact route paths and transport conventions may be chosen during implementation, but must be documented and versioned. Do not expose provider credentials or service-role operations.

## Authentication

### `POST /api/auth/username-login`
Request:
```json
{ "username": "example", "password": "user-supplied-secret" }
```
Behavior:
- normalize username,
- resolve auth email server-side,
- authenticate through Supabase Auth,
- return generic failure for invalid credentials or unknown username,
- rate limit.
Never return the resolved email.

### `POST /api/wallet/challenge`
Request:
```json
{ "walletAddress": "base58-public-key", "purpose": "signup|login|wallet-replace-old|wallet-replace-new|wallet-recovery" }
```
Response contains a short-lived message/challenge payload and expiry. Do not expose nonce reuse.
For `wallet-replace-old`, `wallet-replace-new` and `wallet-recovery`: requires a session, verified email and a sign in within 15 minutes (401, 403 or 403 `reauth_required`). `wallet-replace-old` is only issued for the current wallet. See AUTH_WALLET.md for `POST /api/wallet/replace` and `/api/wallet/recovery/*`. Returns 409 `wallet_unavailable` when the address is the current wallet or linked to any account. Same origin and rate limits as other purposes.

### `POST /api/wallet/verify`
Request contains wallet address, challenge ID, and signature. Backend verifies domain, nonce, purpose, expiry, and signature, then atomically consumes challenge.
`/api/wallet/verify` handles signup and login only. Replacement and recovery challenges are never spent there. Previously, for `wallet-link`, success returned `{ "ok": true }` after the wallet was replaced. Replace and recovery failures: 400 `verification_failed` (bad signature, expired, reused, wrong account), 409 `wallet_unavailable`. No 501 remains. Responses are generic and never include the old or new address of another account.

## Recipient resolution

### `POST /api/recipients/resolve`
Request:
```json
{ "username": "recipient" }
```
Response returns safe display information and a server-issued recipient reference. Do not return arbitrary wallet data unless required for the immediate flow. The backend must re-resolve and validate recipient at payment order creation.

## Token discovery and eligibility

### `GET /api/tokens`
Returns token list sourced exclusively from CoinGecko, with eligibility state and concise rejection reason. Response must include data freshness metadata.

### `POST /api/tokens/eligibility`
Request includes mint and intended amount. Server rechecks CoinGecko thresholds, extension compatibility, and Jupiter route feasibility. Jupiter is used only to establish an executable route.

## Payment order

### `POST /api/payments/order`
Request:
```json
{
  "recipientReference": "server-issued-reference",
  "invoiceReference": null,
  "paymentRequestReference": null,
  "inputMint": "mint-address",
  "inputAmountBaseUnits": "integer-string",
  "currency": "NGN",
  "idempotencyKey": "unique-client-generated-value"
}
```
Server:
- authenticates payer unless guest invoice checkout,
- resolves recipient from trusted server data,
- validates invoice/request state,
- checks token eligibility at payment size,
- creates Jupiter order with configured USDC output and recipient receiver,
- stores a pending payment record,
- returns transaction for signing and a sanitized quote/cost breakdown.

Never accept client-selected recipient wallet or client-asserted output amount as authoritative.

### `POST /api/payments/execute`
Request contains payment reference, Jupiter request ID, signed transaction payload, and idempotency key. Validate ownership and order binding. Call Jupiter `/execute` server-side. Store response as execution evidence, not final settlement proof.

### `GET /api/payments/:reference`
Returns safe payment status and verified details to authorized participant or guest using a secure unguessable reference.

### `POST /api/payments/:reference/reconcile`
Triggers safe server-side verification/reconciliation. Rate limit and authorize appropriately.

Phase 6 (retries): the call goes through the same atomic claim and persisted backoff as every other path. If the next attempt is not yet due, or another worker holds the claim, it returns the current state without a new RPC read. `verificationUnavailable` is true when the attempt hit an RPC error.

### `GET|POST /api/internal/payments/reconcile`
Scheduled backup. Requires `Authorization: Bearer <RECONCILE_SECRET>` (or `CRON_SECRET`), compared in constant time on SHA-256 digests, secrets under 24 characters are never accepted. Unauthorized: 403 with no work done. Any body or client supplied status is ignored. Processes at most 25 due payments (`submitted` or `confirming`, `reconcile_state = pending`, `next_retry_at` due, no live lease) plus expired unsigned orders, then refunds. Response: `{ payments: { found, ran, skipped, resolved, retry, review, expiredUnsigned }, refunds }`. Safe to call repeatedly and concurrently.

Phase 6: the response is unchanged. Internally, `receivedUsdcBaseUnits` is the USDC measured on chain and decides Paid or Underpaid for invoices and requests. A payment whose transaction lacks the evidence to prove the payer side (or whose input exceeds the order's authorized amount) stays in `requires_review` with a generic failure text, and is never `confirmed`. A payment request settled below its minimum has request status `underpaid`.

## Invoices

### `POST /api/invoices`
Merchant-only. Creates invoice with amount, currency, description, expiry selection. Server computes settlement target and minimum using approved pricing/conversion policy.

Phase 6: optional body field `draft: boolean`. With `draft: true` the invoice is saved with status `draft`, the response has `link: null`, and nothing is publicly visible or payable. Without it the invoice is created Awaiting Payment (`open`) as before. Unknown fields are still rejected.

### `POST /api/invoices/:reference/publish`
Merchant owner only, same origin. No body. Moves a `draft` to `open` (Awaiting Payment): recomputes the settlement target and minimum from fresh rates, starts the expiry window now using the draft's chosen length, and returns `{ invoice, link }` like creation. Errors: `404 not_found` (unknown or not yours), `409 not_draft`, `422 description_required | wallet_required | invalid_amount | invalid_invoice`, `503 rates_unavailable`, `401`, `403`.

### `GET /api/public/invoices/:reference`
Returns safe checkout projection only: merchant display name/logo as approved, description, fiat amount/currency, expiry, status, and safe payment instructions. Does not expose private merchant data. A `draft` invoice returns `404 not_found`, the same as an unknown reference. `payment-order` also returns `404 invoice_not_found` for a draft.

### `POST /api/public/invoices/:reference/payment-order`
Guest-capable invoice order endpoint. Server resolves merchant recipient wallet and invoice state. Guest wallet is the payer identity for this transaction only.

### `POST /api/invoices/:reference/cancel`
Merchant owner only. Cannot cancel a payment already submitted without reconciliation. A `draft` can be cancelled.

## Payment requests

### `POST /api/payment-requests`
Authenticated account creates request with amount, denomination, description, optional payer username, and expiry. Strict body (unknown keys rejected):
- Fiat (default): `{ amountMode: "fiat", currency: "NGN"|"USD"|"EUR", amount }`.
- Token: `{ amountMode: "token", tokenMint, amount }`. `amount` is in major units of the token and may not have more fractional digits than the token has decimals. The server reads decimals from the chain (RPC inspection), the symbol, eligibility and price from CoinGecko, and stores the quantity as exact integer base units. The client never supplies a symbol, price or decimals. The legacy USDC request `{ amountMode: "token", currency: "USDC", amount }` (or `tokenMint` equal to the USDC mint) needs no price.
- Token requests require an eligible token and a fresh CoinGecko price (not the cached `usable` window). Errors: `503 market_unavailable` (CoinGecko or mint inspection unavailable, fails closed), `422 token_ineligible` with `reasons[]` (for example `LIQUIDITY_BELOW_MIN`, `PRICE_STALE`), `422 invalid_amount`.
- Response `201`: `{ request, link, pricing? }`. `request` includes `tokenMint`, `tokenDecimals` and `tokenAmountBaseUnits` (string) for token requests. `pricing` (`targetUsdcBaseUnits`, `priceUsd` scaled by 1e18, `fetchedAt`) is indicative only. The price is not stored on the request.
- When a payer starts a payment (`POST /api/payments/order` with `paymentRequestReference`) eligibility and the CoinGecko price are checked again and the USDC owed is recomputed. A price rise that leaves the quote below the new minimum returns `422 amount_below_requirement`; a price drop lowers what is owed. The same `token_ineligible` and `market_unavailable` errors apply.

### `GET /api/payment-requests/:reference`
Returns request details to requester and intended payer according to access rules.

## Refunds

### `POST /api/refunds`
Merchant owner initiates a full or partial refund for a verified original payment. Server calculates remaining refundable amount and constructs a new outgoing USDC transaction for merchant signing.

### `POST /api/refunds/:reference/verify`
Backend independently verifies the submitted refund signature and finalized transfer.

## Admin Review (Phase 6, FEAT-007)
All routes require a signed in user listed in `admin_users`. Everyone else, including merchants and anonymous callers, receives 404.

### `GET /api/admin/review`
Payments in Requires Review: reference, signature, sender, recipient, expected and detected USDC base units (strings), input mint and amount, settlement mint, payment type, verification status, review reason, last attempt time and outcome, latest decision.

### `GET /api/admin/review/:reference`
Payment, Jupiter request id and router, sanitized execute evidence, settlement evidence, status events, reconciliation attempts and decisions. Never returns the order transaction, quote or secrets.

### `POST /api/admin/review/:reference/decision`
Body `{ action, explanation, evidenceRefs }` (strict schema; action is `verified_successful`, `verified_failed`, `unresolved` or `potentially_suspicious`). Same origin required. Returns `{ ok, resultingStatus, verification, decisionId }`. 409 `not_in_review` when the payment is not in Requires Review. A status field in the body is rejected (400). The route cannot set Paid.

### `POST|GET /api/internal/wallet-recovery/complete` response
Bearer `RECONCILE_SECRET` or `CRON_SECRET`. Response `{ completed, skipped, failed }`. `skipped` includes `failed`. Status is 200 when `failed` is 0 and 500 (same body) when any request threw, so the five minute Actions job turns red while the other requests in the batch are still completed. A failure to read the due list returns the plain 500 error body.

### `GET /api/admin/wallet-recovery`
Admin only (`guardAdminRoute`, read limits). Returns `{ requests: [...], history: [...], history_available: boolean }`. If the history function fails (for example the `20261228000000` migration is not applied yet) the pending queue is still returned with `history: []` and `history_available: false`; the failure is logged as `admin_wallet_recovery_history_failed`. Apply migrations before deploying anyway. `history` lists up to 30 recent merchant recovery requests of every state, newest first, each with `id`, `user_id`, `username`, `business_name`, `old_address`, `new_address`, `requested_at`, `completes_at`, `status`, `merchant_review_state`, `state` (`pending_review|awaiting_cooldown|rejected|completed|cancelled`), `completed_at`, `cancelled_at`, `reviewed_at`. `requests` holds the pending merchant recovery requests awaiting review, each with `id`, `user_id`, `username`, `business_name`, `old_address`, `new_address`, `requested_at`, `completes_at`, `merchant_review_state`. No email, proof signature, proof message or token is returned.

### `POST /api/admin/wallet-recovery/:id/decision`
Admin only (modify limits, same origin). Body `{ decision: "approved"|"rejected", explanation (10..2000), evidenceRefs (1..10) }`. 200 `{ ok, decision }`. 409 `{ error: "own_request"|"not_reviewable"|"not_found"|..., message }` when the state changed, the caller is the requester, or the request is not a pending merchant review. Approval never moves a wallet and never shortens the 48 hour cooldown. Rejection closes the request. Every decision is written to `wallet_recovery_decisions` (append only) and `audit_events`. The dashboard at `/admin/review` uses both routes.

## API-wide requirements

- Validate all request bodies with schemas.
- Use authentication and authorization on every private route.
- Rate limit login, wallet challenge, quote, execute, and public invoice endpoints.
- Use idempotency keys for mutation routes.
- Use generic safe client errors; detailed diagnostics stay server-side.
- Never log passwords, signatures containing sensitive payloads, API keys, SMTP credentials, or full authorization headers.
- Use integer base units and decimal-safe arithmetic.
- Version breaking contracts.
- Apply CORS/CSRF protections appropriate to the session model.

## Configuration check (Phase 6, FEAT-009)

There is no HTTP endpoint for configuration status. The check is the local operator command `npm run config:check` (`scripts/check-config.mjs`). It reads `.env.local` and the process environment, prints `ok`, `missing`, `invalid` or `optional_absent` per variable with the failed rule, never prints values, makes no network call, and exits 1 when any required variable is not ok. A web route was avoided on purpose so that configuration state is never exposed over HTTP.

`POST|GET /api/internal/payments/reconcile` (unchanged): `Authorization: Bearer <RECONCILE_SECRET>` or `CRON_SECRET`, at least 24 characters. 403 for a missing or wrong secret, 503 `not_configured` when payments are not configured, 200 `{ payments, refunds }` otherwise.
