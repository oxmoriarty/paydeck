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

### `POST /api/account/password-changed`
Called by the reset form after the password update. Same-origin and signed-in only (401 otherwise, 403 for a foreign origin). The body is ignored: the recipient is the email on the session user. Rate limited to 3 per hour per user (429). Response `200 { status: "sent" | "not_configured" | "failed" }`. `sent` means the SMTP server accepted the message. `not_configured` means SMTP is unset and nothing was sent.

## Recipient resolution

### `POST /api/recipients/resolve`
Request:
```json
{ "username": "recipient" }
```
Response returns safe display information and a server-issued recipient reference. Do not return arbitrary wallet data unless required for the immediate flow. The backend must re-resolve and validate recipient at payment order creation.

## Token discovery and eligibility

### `GET /api/tokens?currency=NGN|USD|EUR`
The signed in user's wallet portfolio (the verified wallet only). `currency` is optional (NGN, USD or EUR): when it is absent the account's preferred currency is used. Returns `{ currency, tokens, truncated, partial }`. A token appears only when its aggregated spendable balance (initialized accounts, Token and Token-2022, summed per mint, mint decimals) is above zero AND CoinGecko gives a positive, unambiguous, non-stale valuation converted to `currency`. Each row has `mint, symbol, name, imageUrl, decimals, spendableBaseUnits, spendableText ("1.55"), frozenBaseUnits, frozenText, fiatValue, fiatText ("$1.55"), priceUsd, priceText (one token in `currency`, "$1.55"), change24hPct?, marketFetchedAt, unsupported[]`. `change24hPct` is optional: CoinGecko's 24 hour price change in percent (a number rounded to 2 places, negative when down) from `h24_price_change_percentage` of the same batched price call. It is omitted when CoinGecko sent none for that token, never estimated. Frozen balances are reported but never counted as spendable. `unsupported` lists why a token can never be paid with (for example a transfer hook); such a token stays visible. 400 for an unknown currency, 403 before onboarding is complete, 503 `market_unavailable` when RPC or CoinGecko cannot answer (never a guessed list). The 503 body is `{ error: "market_unavailable", source: "market" | "wallet", message }`: `source` is `wallet` when the Solana RPC balance read failed and `market` for any CoinGecko failure (it carries no other detail). The client shows "Token prices are unavailable right now." or "Your wallet balance couldn't be read right now." with a "Try again" button. An empty wallet returns `tokens: []` without calling CoinGecko, and a token CoinGecko does not know or refuses is omitted without failing the rest. Pricing is batched (100 addresses per price call, 50 per identity call) for at most 300 mints per request (`truncated`); the client shows the top 50 by value and the rest behind "show more". Mints CoinGecko could not price are omitted and set `partial`. No cache.

### `POST /api/tokens/search`
Body `{ query, currency? }` where `query` is a token name, symbol or full mint address (1 to 64 characters, no control characters; text queries are 2 to 64 characters of letters, digits, space and `.$_-+&'`). Same origin, authenticated, wallet onboarding complete. Rate limited per user (`token-search`, 20 per minute) and per client address (`token-search-ip`, 120 per 10 minutes, keyed by `trustedClientIp`; skipped when the address is unknown, see D-33). 429 when exceeded, 400 for an invalid body, 503 `market_unavailable` (with the same `source` field) when CoinGecko or RPC is down.
- Name or symbol: CoinGecko Search Pools & Tokens (`/onchain/search/pools`, Solana) finds tokens, which are mapped to mints, deduplicated and priced through the batched price endpoints. RPC supplies the wallet balance, decimals, program and extensions. Jupiter is not used.
- Address: the same row shape, built from the mint's CoinGecko pools (price, liquidity, 24h volume) and RPC.
- Response `{ currency, kind: "text" | "address", results, notice }`. `results` holds at most 10 rows, tokens held first, then by CoinGecko liquidity and volume. Each row has the full `mint`, `symbol`, `name`, `imageUrl`, `decimals`, `held`, `spendableBaseUnits`, `spendableText` ("0" when not held), `frozenText`, `fiatText` (value of the balance in the preferred currency, for example "₦0.00" when not held), `priceUsd`, `priceText` (one token in the preferred currency), `serverReason` and `serverReasonCode` (Token-2022 extension, frozen, liquidity below minimum, volume below minimum, otherwise null). `notice` explains an empty result (invalid text, unknown address, no CoinGecko market).
- Rows are display data. Not held, balance below the amount owed, or a `serverReason` makes the client show the row inactive (`rowState` in `src/lib/payments/token-row-state.ts`). Route executability is not known at search time (Jupiter is not used), so it is checked by `POST /api/tokens/eligibility` when a row is chosen. Order creation rechecks balance, eligibility and settlement server side and does not trust search results.
- Legacy body `{ mint, currency }` is still accepted and returns the original single mint outcome: `invalid_address`, `mint_not_found`, `not_a_mint`, `unsupported`, `not_indexed`, `not_held`, `frozen_only`, `valuation_unavailable`, `held` (only `held` is `selectable` and carries a `token` row).

### `POST /api/tokens/eligibility`
Request: `mint`, `amountBaseUnits`, optional `minimumUsdcBaseUnits`. Evaluates one specific payment for the signed in user's wallet and returns `status`, per token `reasons` and `warnings`. Rules: insufficient spendable balance (`INSUFFICIENT_BALANCE`, plus `ACCOUNT_FROZEN` when frozen funds exist), no executable Jupiter route to USDC, route output below `minimumUsdcBaseUnits` after any Token-2022 transfer fee (`SETTLEMENT_NOT_MET`), liquidity below USD 50,000, 24h volume below USD 10,000, price impact above 1% (reject) or above 0.5% (warning), stale market data, unsupported Token-2022 or account state. The same checks run again server side when `POST /api/payments/order` creates the order (balance, market refresh, mint state, route and settlement), so the client check is advisory. Jupiter is used only to establish an executable route.

## Payment order

### `POST /api/payments/order`
Request:
```json
{
  "recipientReference": "server-issued-reference",
  "invoiceReference": null,
  "inputMint": "mint-address",
  "inputAmountBaseUnits": "integer-string",
  "currency": "NGN",
  "idempotencyKey": "unique-client-generated-value"
}
```
Server:
- authenticates the payer (always: a request without a session gets 401; guests use `POST /api/public/invoices/:reference/payment-order` below),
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

Phase 6: the response is unchanged. Internally, `receivedUsdcBaseUnits` is the USDC measured on chain and decides Paid or Underpaid for invoices. A payment whose transaction lacks the evidence to prove the payer side (or whose input exceeds the order's authorized amount) stays in `requires_review` with a generic failure text, and is never `confirmed`.

### Invoice orders calculate the input (checkpoint 4)
For `invoiceReference`, `inputAmountBaseUnits` is optional and ignored; the server returns the calculated `payment.inputAmountBaseUnits`, `quote.invoice` (`targetUsdcBaseUnits`, `minimumUsdcBaseUnits`, `netExpectedUsdcBaseUnits`, `spendableBaseUnits`, `inputDecimals`, `estimateInputBaseUnits`, `quotesUsed`) and `requirement`. For `recipientReference` the amount is required (`422 amount_required`). Error bodies may carry `detail` (base unit strings). Extra fields (a client tolerance or minimum) are rejected with 400. `POST /api/payments/execute` returns `409 order_insufficient` when the stored quote no longer covers the minimum.

## Invoices

### `POST /api/invoices`
Merchant-only. Creates invoice with amount, currency, description, expiry selection. Server computes settlement target and minimum using approved pricing/conversion policy.

Phase 6: optional body field `draft: boolean`. With `draft: true` the invoice is saved with status `draft`, the response has `link: null`, and nothing is publicly visible or payable. Without it the invoice is created Awaiting Payment (`open`) as before. Unknown fields are still rejected.

### `POST /api/invoices/:reference/publish`
Merchant owner only, same origin. No body. Moves a `draft` to `open` (Awaiting Payment): recomputes the settlement target and minimum from fresh rates, starts the expiry window now using the draft's chosen length, and returns `{ invoice, link }` like creation. Errors: `404 not_found` (unknown or not yours), `409 not_draft`, `422 description_required | wallet_required | invalid_amount | invalid_invoice`, `503 rates_unavailable`, `401`, `403`.

### `GET /api/public/invoices/:reference`
Returns the safe checkout projection of a payable invoice only: merchant display name, description, fiat amount/currency, expiry, status, USDC amount due and minimum, and safe payment instructions. No wallet, no account identity, no internal ids. Unknown, malformed, draft, expired, cancelled, paid, underpaid and processing invoices all return the identical `404 { error: "invoice_unavailable", message: "This invoice is not available." }`. Rate limited per network address.

### `POST /api/public/invoices/:reference/payment-order`
Guest invoice order. No session needed. Same-origin only. Request (strict, any other field is a 400):
```json
{ "payerWallet": "<guest wallet>", "inputMint": "<optional, must be the USDC mint>", "inputAmountBaseUnits": "<optional, ignored>", "idempotencyKey": "..." }
```
The server resolves the invoice, takes the recipient from the invoice's immutable wallet snapshot and the amount from the invoice's USDC target, ignores any amount sent, and refuses any `inputMint` other than USDC (`422 guest_usdc_only`). It checks the guest's USDC token account over RPC (initialized, owned by the guest wallet, balance at least the amount; otherwise `422 insufficient_usdc`), builds a direct USDC `TransferChecked` (plus an idempotent recipient account creation when the merchant USDC account is missing) with the guest wallet as fee payer and signer, and stores a payment with router `direct_usdc`. Jupiter and token eligibility are not used. Response: `{ payment, replayed, transaction, requestId, payerWallet, recipient: { merchantName, wallet }, amountUsdcBaseUnits, minimumUsdcBaseUnits }`. The recipient wallet is returned so the guest can see it before signing. Rate limited per caller (trusted IP hash only, no wallet keyed bucket) and per invoice (charged only for callers within their own limit) in 60 second fixed windows (defaults 10 and 120, env `PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN` and `PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN`): denied with `429` and `Retry-After`. Only requests that pass the pre-checks count; unknown, expired, cancelled and paid invoices and bad bodies use a separate flood bucket of 60 per IP per minute. Also `422 insufficient_sol` when the guest wallet cannot pay the network fee and rent. Errors: `404 invoice_unavailable` (identical for every invoice that cannot be paid), `400`, `403` (cross site), `409 order_outdated` (replay of an order stored before the current quote shape; start again), `422 self_payment | idempotency_conflict`, `429`, `503 chain_unavailable | not_configured`. Rate limits: per network address and per invoice reference.

`POST /api/payments/execute` authorization: no session and no `guestWallet` body field gives `401` before any lookup, for every reference. `guestWallet` (a wallet address string) is the guest proof; it is the only guest credential accepted and the payment decides whether it matches. Credentials that do not match the payment (wrong account, wrong wallet, unknown reference) give the same uniform `404`. Rate limited per account or per network address.

`POST /api/payments/execute` for a `direct_usdc` payment validates that the signed message equals the ordered message and is signed by the guest wallet, records the submission (duplicate signature protection, one in-flight payment per invoice), broadcasts through Solana RPC `sendTransaction` instead of Jupiter, and then verifies the finalized transaction independently like any payment. A failed broadcast is treated as ambiguous (the chain decides), never as failed or paid. Guest execute, reconcile and `GET /api/payments/:reference` are authorized by the unguessable payment reference; unauthenticated status reads are rate limited.

## Authentication return destination

`/login?next=<path>` and `/signup?next=<path>` accept a destination validated by `src/lib/auth/return-to.ts`: `/app`, `/app/<segments>`, `/app/pay?to=<username>`, `/i/<invoice reference>`, `/u/<username>`, `/receipt/<payment reference>`. Only allowlisted query keys survive. Anything else is replaced by `/app` (or a bare `/login`). `GET /auth/confirm?token_hash=<hash>&type=<recovery|signup|email|email_change|invite|magiclink>&next=<path>` verifies the email token on the server (`verifyOtp`), so it works on any device. `recovery` redirects to `/reset-password/update`. `signup` and `email` verify on a cookie free client, revoke the created session, set no cookie and redirect to `GET /auth/verified` (page, no data); a rejected signup or email token redirects to `/auth/verified?result=used`. Other types redirect to `/signup` (with a validated `next`). Unknown type, missing or malformed token, or a rejected token redirects to `/login?error=link`. A `code` parameter (old template) is exchanged like `/auth/callback`. `/auth/callback?next=` sends a valid destination through `/signup?next=`, which continues once the account is complete. A failed code exchange redirects to `/login?error=link` (invalid or expired link) or `/login?error=browser` (a code link, which needs the PKCE code verifier of the requesting browser, was opened in a different browser). The login page shows "This link was opened in a different browser. Open it on the device where you signed up, or log in." for `browser`.

### `POST /api/invoices/:reference/cancel`
Merchant owner only. Cannot cancel a payment already submitted without reconciliation. A `draft` can be cancelled.

## Refunds

### `POST /api/refunds`
Merchant owner initiates a full or partial refund for a verified original payment. Server calculates remaining refundable amount and constructs a new outgoing USDC transaction for merchant signing. Personal accounts get 403 `forbidden`. A payment with no invoice (Normal Pay) gets 409 `refund_not_allowed` with the message "Only invoice payments can be refunded.", checked in `createRefund` and again in SQL `create_refund`.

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

## Account preferences

### `GET /api/account/preferences`
Signed in, onboarding complete (`401`, `403`). Returns `{ currency }` with `NGN`, `USD` or `EUR` (default `USD`).

### `PATCH /api/account/preferences`
Same origin, signed in, onboarding complete. Body `{ "currency": "NGN" | "USD" | "EUR" }`. Validated on the server and again in the database function. Returns `{ currency }`. `400` for an invalid body or code, `401`, `403`.

## Order errors added by the approved decisions
`POST /api/payments/order` (and the guest order) can also return: `422 insufficient_usdc` (USDC payer without enough USDC), `422 insufficient_sol` (not enough SOL for network fee and rent), `422 quote_unprotected` (the quote has no worst case figure), `422 token_ineligible` with `EXT_TRANSFER_FEE` for a fee token while `TOKEN_2022_TRANSFER_FEE_SUPPORT` is off, `503 chain_unavailable`. A signed in USDC order returns a direct transfer (router `direct_usdc`) with no Jupiter fields.

## Embedded wallets, recipients and transfer requests (2027-01-10)
- `GET /api/wallet/embedded/info`: returns `{ enabled: false }` unless both Openfort env keys are valid and the migration is applied. Otherwise returns the public keys, the cluster, `browserRpcUrl`, the account's wallet `kind` and `passkeyCheck` (`true`, `false` or `null` when not applicable or unknown).
- `POST /api/recipients/resolve` `{ address }`: returns `adr_` reference, address, username if a Paydeck wallet. `503` when the safety check cannot run.
- `POST /api/payments/order`: `addressReference` (exactly one target), `recipientGets` (`send_as_is` or `convert_usdc`, absent keeps swap, refused with invoices), `references` and `memo` for address transfers. Quote carries `sendAsIs`.
- `POST /api/payments/order` error `409 send_as_is_unavailable`: `recipientGets=send_as_is` was requested but Send as is is not available (migration not applied or check failed). Nothing is built and the order is never converted to USDC. The client tells the payer: "Send as is isn't available right now. Choose Convert to USDC or try again later." The server logs `send_as_is_unavailable` with reason `migration_missing` or `database_error`.
- `POST /api/payments/transfer-request`: resolves a Solana Pay transfer request.
- `POST /api/tokens/eligibility`: accepts `recipientGets=send_as_is` (price and mint policy only).
- `GET|PATCH /api/account/preferences`: `recipientGets` added next to `currency`. `PATCH` returns `503` when the migration is not applied.

## Openfort and passkey check routes (2027-01-11)
- `POST /api/wallet/embedded/link`: needs a session, a verified email and no existing wallet. Body carries the address and the SIWS signature over the existing challenge (purpose signup). The server verifies Ed25519 over the message against the address and inserts the wallet with `wallet_kind = 'embedded'`. Paydeck has no Openfort server credential, so it cannot ask Openfort whether the address is an Openfort wallet. The signature proves control of the key. Marking an external wallet as embedded only changes the owner's own signer and fails closed.
- `POST /api/wallet/replace`: takes `newWalletKind` (`external` or `embedded`) and uses `replace_wallet_with_kind`.
- `POST /api/wallet/recovery/request`: returns `403` for embedded wallets. The 48 hour Paydeck recovery is for external wallets only.
- `GET /api/passkey/state`: returns `{ available: false }` for non-embedded accounts or when the feature is not usable, otherwise `{ available: true, enabled, credentials }`.
- `POST /api/passkey/challenge`: issues a server challenge for a purpose (`register`, `enable`, `send` or `disable`). A `send` challenge is bound to the payment or refund reference. 32 random bytes, stored as a SHA-256 hash, single use, 180 second expiry.
- `POST /api/passkey/register`: stores a credential (credential id, SPKI public key, counter). Maximum 3 per account.
- `POST /api/passkey/enable`: one assertion as proof of possession, then the check is switched on.
- `POST /api/passkey/disable`: needs a successful assertion and deletes the stored credentials.
- `POST /api/refunds/[reference]/submit-signed`: embedded merchant wallets only, rate limited, same origin. Body: the signed transaction, plus `passkey` when the check is on. Errors: `502 send_failed`, `403 passkey_required`, `403 passkey_failed`, `503` when the passkey state cannot be read.
- `POST /api/payments/execute`: accepts a `passkey` body field. With the check on for an embedded wallet account: missing returns `403 passkey_required`, invalid returns `403 passkey_failed`, state unreadable returns `503` (fail closed). Before the migration nothing is enforced.
- All passkey routes are session only and same origin.

- `POST /api/passkey/confirm`: body is an assertion for a challenge of purpose `enable`. Single use, no side effect. `200 { ok: true }` or the same refusal as other passkey routes. Used right before Export key shows the key.
- `POST /api/passkey/reset/email-code`: sends a one time code to the REGISTERED email (never an address from the request). Fresh sign in required (403 `reauth_required`).
- `POST /api/passkey/reset/email-verify`: body `{ code }`. A valid code records a 15 minute, single use proof (400 `code_invalid` otherwise).
- `POST /api/passkey/reset/request`: needs the proof. Creates a pending reset with `completesAt` 48 hours later. Returns `{ ok, requestId, completesAt, notification }`. 409 `already_pending` or `not_enabled`, 403 `email_not_verified`. The check stays on and enforced during the wait.
- `POST /api/passkey/reset/cancel`: cancels the pending reset (409 `not_pending` if none).
- `POST /api/passkey/reset/complete`: completes a reset whose wait is over (atomic, `superseded` if the check changed after the request). Normally run by the sweep or the state read.
- `GET /api/passkey/reset/state`: `{ available, completed, pending: { completesAt, requestedAt } | null }`. `{ available: false }` before migration `20261231020000` is applied or for non-embedded accounts.
- Sweep: `/api/internal/wallet-recovery/complete` also completes due resets (same bearer secret).

### Passkey check reset (D-43)
All need same origin, a session, a verified email, a sign in within 15 minutes (403 `reauth_required`), an embedded wallet and both passkey migrations (else 404 `not_found`). `POST /api/passkey/reset/email-code` sends a code to the registered email (3 per 10 minutes). `POST .../email-verify` body `{ code }` records a 15 minute single use proof. `POST .../request` creates the pending reset: 200 `{ ok, requestId, completesAt, notification: sent|not_configured|failed, message }`, 403 `email_not_verified`, 409 `already_pending|not_enabled`. `POST .../cancel`: 200 or 409 `not_pending`. `POST .../complete`: 200 `{ ok, completed }` only after the wait, else 409 `wait_not_over|not_pending`. `GET .../state`: `{ available, pending: { completesAt, requestedAt } | null, completed }`, and completes a due reset first. The check stays on until completion.

`POST /api/payments/execute` order binding errors (D-44): `422 order_binding` with `message` "This payment was updated. Review it again before sending." when the request id does not match the stored order, or "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again." when the signed message differs or the payer did not sign. For a direct transfer, a signed message that only adds read-only Lighthouse assertion instructions to the ordered instructions is accepted. Swap orders require identical message bytes.

`POST /api/payments/execute` (D-45): a swap from metis, dflow or okx whose signed message only adds read-only Lighthouse instructions (lookup tables unchanged, fully signed) is accepted. A modified JupiterZ swap returns `422 order_binding` with "Your wallet added extra checks this route does not allow. Try again; Paydeck will pick a different route."

## Wallet signing context and signed message (D-46)
- `POST /api/wallet/verify` and the wallet replace and recovery routes accept an optional `signedMessage` (base64, at most 1500 characters): the bytes the wallet reports it signed. If absent, the signature is verified over the exact challenge text. If present, the server accepts the signature over the exact text, or over that text wrapped in the Solana off-chain message header, and rejects anything else with the usual generic `verification_failed`.
- `POST /api/payments/execute` accepts optional `walletName` (at most 60 characters) and `walletPlatform` (`extension`, `in-app`, `deeplink`, `embedded`). They are untrusted, used only in the `wallet_signing_refused` log, and never change a decision.
- An order binding refusal stays 422 `order_binding`. The message says nothing was sent and nothing was charged.

## Receipt files

`GET /receipt/<reference>/image` returns `image/png` and `GET /receipt/<reference>/pdf` returns `application/pdf` of the receipt shown at `/receipt/<reference>/view`. Both call the same `viewableReceipt` function as the receipt pages: a participant, or anyone holding the reference of a guest payment (no payer account). Everything else, a malformed reference included, is `404`. Rate limit `receipt-file` (20 per minute per account, or per hashed client address for a guest) answers `429` with `Retry-After`. Responses carry `Cache-Control: private, no-store, max-age=0`, `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment; filename="paydeck-receipt-<reference>.png|pdf"`. Times are UTC. The files contain no email, no secret and no estimate.

## Activity data (internal)
`/app/activity` and Home's Recent activity read `invoiceStore().activity(userId, limit)`, which calls the SQL function `list_user_payments`. Each item has the old fields plus optional `counterparty_address` (the other side's wallet address only), `input_symbol`, `input_name` and `input_decimals` (the paying token as saved with the payment, null for older payments). The optional fields are absent before migration `20261231040000`, and the app then falls back to the username or "Guest wallet" and to the lookup. At page load, for rows without saved details, the Activity page makes at most one CoinGecko token info batch call (`tokens/multi`, name, symbol and logo, cached in process, at most 12 distinct mints) and at most one Solana RPC mint inspection call (decimals, only for paying tokens that are not SOL or USDC and have no saved decimals). Jupiter is never used for this. A failed lookup keeps the short mint. No new HTTP route.
