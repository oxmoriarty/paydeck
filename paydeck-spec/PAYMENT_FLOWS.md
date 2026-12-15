# Payment Lifecycle, Settlement, and Refunds

## Payment status model

- `Initiated`
- `Awaiting Signature`
- `Submitted`
- `Confirming`
- `Confirmed`
- `Failed`
- `Expired`
- `Requires Review`

Use explicit, validated state transitions. A payment can be `Confirmed` at a transaction-observation level while invoice settlement still awaits final verification. Store verification state separately where needed.

## Invoice status model

- `Draft`
- `Awaiting Payment`
- `Processing`
- `Paid`
- `Underpaid`
- `Expired`
- `Cancelled`

Lifecycle: Draft -> Awaiting Payment -> Processing -> Paid or Underpaid. Awaiting Payment can also become Expired, and Draft or Awaiting Payment can become Cancelled. Draft is entered only at creation (`draft: true`) and left only by an explicit publish or by cancelling. A Draft is private: guests and payers get a not found response, no order can be created, and it never expires. Publish validates the required fields, recomputes the settlement target and minimum from fresh rates and starts the expiry window at publish time. Expiry applies only to Awaiting Payment.

A transaction submitted before invoice expiry must still be reconciled even if the invoice expires during confirmation. A successful Underpaid transaction consumes the invoice and prevents another payment.

## Required backend verification

Before final settlement, independently verify:
1. Signature exists and transaction executed successfully.
2. Transaction reached `finalized` commitment.
3. Recipient wallet is the server-resolved verified wallet.
4. Correct USDC mint was received.
5. Correct token program and destination token account were used.
6. Actual USDC amount received is derived from on-chain transaction/account data.
7. Invoice/payment reference association is valid.
8. Signature has not been used by another payment.
9. Payment is not a replay or duplicate.
10. Relevant transaction instructions and account changes are consistent with the expected payment flow.

Do not trust client-provided amount, destination, status, token mint, or success message.

## Invoice settlement

- Invoice target is derived from the fiat invoice amount using approved CoinGecko price/conversion data and a documented timestamp policy.
- Invoice stores a USDC settlement target and minimum acceptable settlement in base units.
- Approved tolerance (D-06): `INVOICE_SETTLEMENT_TOLERANCE_BPS`, default 50. Minimum is `ceil(target * (10000 - bps) / 10000)` in USDC base units. The tolerance applies to invoices only. Both the nominal target (`settlement_target_usdc_base_units`) and the minimum acceptable amount (`minimum_settlement_usdc_base_units`) are stored and exposed. Normal Pay (username, QR) has no minimum: the payer enters the amount.
- One successful transaction per invoice. No partial payments. An Underpaid invoice is final: it cannot be topped up and nothing is refunded automatically. Overpayment is Paid; the actual received amount and the excess are recorded in `payments.settlement_evidence`.
- Invoice statuses (stored code, label): `draft` Draft, `open` Awaiting Payment, `processing` Processing, `paid` Paid, `underpaid` Underpaid, `expired` Expired, `cancelled` Cancelled. Allowed transitions are enforced in the database (`invoice_transition_allowed`, trigger `invoices_transition_guard`) and mirrored in `INVOICE_TRANSITIONS`: draft to open or cancelled; open to processing, expired, cancelled, paid or underpaid; processing to open, expired, paid or underpaid; paid, underpaid, expired and cancelled are final. Payment statuses: Initiated, Awaiting Signature, Submitted, Confirming, Confirmed, Failed, Expired, Requires Review (`payment_transition_allowed`).
- The invoice recipient wallet is a snapshot taken when the invoice becomes payable and cannot change. Expiry choices are 15 minutes, 1 hour and 24 hours (default 15 minutes), validated on the server.
- Refunds are separate: a merchant-signed USDC transaction that references the original payment. A refund never reverses or changes the invoice status.
- Settlement verification is shared by every payment (invoice and Normal Pay). The amount is the USDC the recipient account gained in the finalized transaction, measured by the backend. Each settlement stores expected, actual, tolerance and minimum (`payments.settlement_evidence`).
- Swap input is derived from the transaction, not from the payer balance drop. Network fee, recipient ATA rent and permitted owned account rent are separated out. The input must not exceed the amount the Jupiter order authorized. Debits to unrelated accounts, unexplained SOL debits, another token leaving the payer, or missing fee, instruction or inner instruction data lead to Requires Review, never Paid.
- If actual finalized USDC received is at least the configured minimum: mark `Paid`.
- If actual finalized USDC received is below minimum: mark `Underpaid`.
- Full actual output goes to merchant in either case.
- Do not permit top-up after Underpaid.
- Merchant may create a new invoice for the remaining amount.
- If actual output exceeds target: mark Paid and record excess; merchant receives all output.

## One payment per invoice

Use database locking/atomic updates to prevent concurrent payment attempts. A successful on-chain payment consumes the invoice. If two payments race, record both signatures and actual transfers for reconciliation, but never silently associate two payments as one invoice settlement. Escalate unexpected duplicate transfers for manual review.

## Refunds

Refund is a new outgoing USDC transfer, not a reversal of the original transaction.
- Refunds are for merchant invoice payments only (`payments.invoice_id` is not null). Personal accounts never see refund actions. A Normal Pay payment, including one a merchant received, is never refundable. Old refund records on such a payment stay visible read-only.
- Merchant initiates a full or partial refund.
- Refund destination is the verified payer wallet from the original payment, including guest payer wallet.
- Merchant signs a new transaction.
- Refund amount cannot exceed the available refundable amount derived from the original verified received output, less prior completed refunds.
- Link refund record to original payment.
- Independently verify refund signature and finalized transfer.
- No automatic refunds.

## Recovery and reconciliation

If Jupiter `/execute` or the client times out:
- preserve transaction signature and request identifiers if available,
- query Solana using configured RPC,
- inspect transaction status and account changes,
- retry only safe read/verification operations,
- never blindly resubmit a second transaction,
- update payment state idempotently,
- notify the user of verified outcome.

Background reconciliation must process stale `Submitted`, `Confirming`, and `Requires Review` payments. If scheduled jobs are not available under free constraints, document the fallback and do not imply automatic background processing exists.

### Phase 6: immediate primary reconciliation, scheduled backup

1. **Primary.** As soon as Jupiter `/execute` returns (success, failure or timeout), the backend persists the signature and sanitized execute evidence, then runs one verification attempt through the shared verifier (`runReconcileAttempt(..., "immediate")`). Jupiter's response is evidence only. Paid needs the finalized on-chain verification.
2. **Persisted retries.** Every attempt takes an atomic claim in SQL (`claim_payment_reconcile`), is logged in `payment_reconcile_attempts` and updates `payments.reconcile_attempts`, `last_attempt_at`, `next_retry_at`, `last_error`, `reconcile_state`. Nothing lives in process memory and no request waits for a retry, so a restart or a new serverless instance continues from the database.
3. **Backoff.** After failed attempt `n`, the next attempt is due `min(30 * 2^(n-1), 3600)` seconds later: 30s, 60s, 120s, 240s, 480s, 960s, 1920s, then 3600s. No jitter. Constants are in `src/lib/payments/retry-policy.ts`.
4. **Temporary versus permanent.** Temporary and retried: transaction not found, seen but not finalized, RPC error or rate limit, internal error. Resolved and never retried: Paid (`confirmed`), failed on chain, not landed after the blockhash expired. Permanent and sent to Requires Review without retrying: signature mismatch or conflict, wrong signer, mint, recipient or over-authorized input, insufficient evidence, invoice conflict.
5. **Exhaustion.** After 36 unresolved attempts (about 29 hours with the schedule above) the payment moves to `requires_review` with `failure_code = reconcile_exhausted` and `reconcile_state = review`. Resolved and review payments are excluded from later sweeps.
6. **Backup.** The scheduled endpoint and opportunistic processing (a status poll schedules a bounded batch of 2 due payments after its response) call the same `runReconcileAttempt`. A payment is claimed only if it is `submitted` or `confirming`, `reconcile_state = pending`, due, and not under a live 60 second lease. Duplicate or overlapping scheduler runs get "not claimed" and do nothing. A crashed worker's lease expires, so the payment is picked up again. A second payment is never created: reconciliation only reads the chain and applies `settle_payment`, which is idempotent per payment.
7. **Manual re-check** (`POST /api/payments/:reference/reconcile`) uses the same claim and schedule. If the next attempt is not due or another worker holds the claim, it returns the current state.

Limit: without an external scheduler on Hobby (daily cron only), retries after the immediate attempt depend on user polling or other backend activity, plus the daily sweep.

## Fee and amount presentation

Before wallet signing, show a concise total and expandable details:
- input amount/token,
- estimated USDC output,
- swap/platform fees with denomination,
- route costs,
- price impact,
- slippage,
- network fee,
- ATA rent if applicable,
- total estimated sender cost.

Clearly label estimates. After finalization, show actual on-chain amounts and fees where verifiable.

## Configuration and live status (Phase 6, FEAT-009)

Before running any live flow, run `npm run config:check`. It reports presence and shape only. The lifecycle described above has been exercised only on PGlite and hand built fixtures. Live Jupiter order and execute, live RPC verification, wallet signing and Mainnet settlement are untested. The operator procedure is MAINNET_ACCEPTANCE.md. Nothing in the lifecycle is automatic on Mainnet: the payer signs every payment and the merchant signs every refund.

## Guest invoice payment (direct USDC transfer)

Applies only to a payable merchant invoice opened by a signed out visitor who chooses Pay as guest.
1. Guest connects an external Solana wallet. The browser asks `POST /api/public/invoices/:reference/payment-order` with the wallet only.
2. Server: invoice exists and is open and unexpired, wallet is not the merchant wallet, guest USDC token account is initialized, owned by the wallet and holds at least the invoice USDC target. Builds a direct USDC `TransferChecked` to the merchant wallet snapshot, stores the payment (`payer_user_id` null, router `direct_usdc`, input and output mint both USDC) and returns the transaction with merchant name and recipient wallet.
3. Guest reviews merchant, recipient wallet and amount, signs in their wallet. Cancel drops the order.
4. `POST /api/payments/execute`: message equality with the order, guest signature, idempotency key, unique signature, invoice lock (`record_submission`). Broadcast through RPC.
5. Reconcile reads the finalized transaction and verifies payer signature, blockhash, destination account, mint and received USDC. Only then is the payment Confirmed and the invoice Paid, Underpaid (below the minimum) or Paid with excess.
Never mark Paid from the broadcast result. The amount is the invoice target (paying exactly the nominal amount); minimum and tolerance rules are unchanged.

## Return after authentication

Protected routes redirect to `/login?next=<validated destination>`. After login or signup the destination loads fresh server data: the invoice page re-reads the invoice and shows the multi-token checkout for signed in payers, and no quote, order or unsigned transaction is carried across. Stored wallet deeplink flow records are cleared when login or onboarding completes.

## Portfolio, mint search and payment eligibility (checkpoint 3)
**Portfolio (visibility).** RPC `getTokenAccountsByOwner` for the Token and Token-2022 programs, aggregated per mint with the mint's decimals. Listed only when spendable > 0 and CoinGecko gives a positive reliable value in the user's chosen currency. Shown as logo, name, symbol, balance ("1.55 USDC") and value ("$1.55"), with the whole part of both grouped by commas ("546,000 BONK", "₦1,415.11"), and "<₦0.01" for a tiny positive value. Values use the account's preferred currency (NGN, USD or EUR, stored on the profile, default USD). The API takes an optional `currency` that overrides it. Native SOL is added from RPC `getBalance` (not a token account), priced through CoinGecko under the wrapped SOL mint like other tokens, listed while the balance is above zero, shown with its full balance, labelled "SOL" / "Solana". Its spendable amount (used for the balance check and `balanceOf`) is the balance less `SOL_SAFETY_MARGIN_LAMPORTS`, and it is never frozen. Wrapped SOL in token accounts is a separate row named "Wrapped SOL" that cannot be chosen, because paying with the `So111...112` mint spends native SOL. Search ("SOL", "Solana", the mint) returns the same native row, greyed with 0 when the balance is zero. At most 300 mints are priced per load; the top 50 by value are shown and the rest are behind "show more".
**Mint search.** Validate address, inspect the mint (RPC), confirm it is a supported mint and identify the program, resolve identity and market (CoinGecko), inspect the wallet's accounts for the mint, compute spendable balance, check valuation reliability. Outcomes: invalid address, mint not found, not a token, unsupported, not indexed, not held (clear state, not selectable), frozen only, valuation unavailable, held. A held result already in the portfolio is not listed twice.
**Payment eligibility (per payment).** Evaluated for the specific payment, never hiding portfolio assets globally: insufficient spendable balance, cannot satisfy the settlement amount through an executable route (net of Token-2022 fee), no Jupiter route to USDC, liquidity < USD 50,000, 24h volume < USD 10,000, price impact > 1% (reject) or > 0.5% (warn), stale data, unsupported Token-2022 or account state. Rechecked server side at order creation (`POST /api/payments/order`): spendable balance via RPC, fresh CoinGecko data, mint state, route and settlement minimum.

## Automatic invoice input calculation (checkpoint 4)

Authenticated invoice payment: the payer picks one eligible token from the portfolio. Paydeck calculates the input; the payer never types or sends an amount (a client `inputAmountBaseUnits` is accepted by the schema and ignored, so an old client cannot break, and the server never uses it). Tolerance and minimum come from the stored invoice (`minimum_settlement_usdc_base_units`, the same ceil formula the backend verifies with), never from the client.

1. `POST /api/payments/order` with `invoiceReference`, `inputMint`, `idempotencyKey`.
2. Server: invoice payable check, token gate (fresh CoinGecko, RPC mint, spendable balance), recipient ATA and rent (`getMinimumBalanceForRentExemption`, dynamic), bounded ExactIn requote (see JUPITER_INTEGRATION.md), final eligibility at the calculated amount (price impact, settlement minimum, balance).
3. The order is only created and a transaction only returned when the expected USDC (net of a transfer fee) is at least the minimum. A known insufficient order is never payable or signable.
4. Review before signing shows separate rows: invoice amount, minimum acceptable USDC, input token, available balance, calculated input, expected USDC output, minimum after slippage, price impact, swap fee, platform fee, fee token, slippage, network fee, recipient USDC account rent, total cost (input token plus SOL). Estimates are labelled as such.
5. `/api/payments/execute` revalidates before anything is sent: the order is still `awaiting_signature` and not expired, request id and signed bytes match the stored order and taker, the stored quote's net expected USDC is at least `required_minimum_usdc_base_units` (else `409 order_insufficient`, payment `failed`, nothing sent), and `record_submission` re-checks the invoice (payable, not expired, recipient snapshot). Market data is not re-fetched at execute: the order lives at most `PAYMENT_ORDER_EXPIRY_SECONDS` (default 60).

Failures: `422 token_ineligible` with `INSUFFICIENT_BALANCE` and `detail.requiredInputBaseUnits/spendableBaseUnits`; `422 quote_below_minimum`; `503 busy` (429 or budget); `503 route_unavailable`; `422 order_*` for an invalid Jupiter order.

Not affected: normal Pay (`/app/pay`) keeps the typed amount and returns `422 amount_required` without one; guest invoice checkout stays USDC only without Jupiter.

## QR scanning (checkpoint 5)
The in-app scanner accepts only Paydeck links on the app origin: `/i/<invoice reference>` and `/u/<username>`. The payload gives a reference or username, never an amount, recipient, wallet or status; any query string or fragment makes it unsupported. Invoice: go to `/i/<reference>`; signed in payers get the full multi-token checkout, signed out visitors get Pay as guest (USDC only) or Login / Sign up returning to the invoice. Personal: signed in goes to `/app/pay?to=<username>` and the recipient is resolved again by the backend; signed out goes to login with the destination preserved by `return-to.ts` and is never treated as a guest invoice. Expired, cancelled, paid, unknown and repeated invoice scans are decided by `/i/<reference>` from the database at that moment.

## Direct USDC for signed in payers (approved decisions)
A signed in payer who selects USDC pays by a direct SPL `TransferChecked` built by the server (`src/lib/payments/direct-usdc.ts`, router `direct_usdc`), the same builder guests use. No Jupiter call, no market, route, liquidity or price impact check. For an invoice the amount is the full invoice USDC amount. Checks: the payer's USDC account over RPC (`422 insufficient_usdc`), and the payer's SOL (below). The signed transaction is broadcast through RPC `sendTransaction`, then verified from the finalized chain like every payment. `/api/tokens/eligibility` answers USDC with a balance check only.

SOL network fee check. Required lamports are the network fee for the exact message (`getFeeForMessage`) plus the rent of a recipient token account that must be created (`getMinimumBalanceForRentExemption(165)`) plus a margin of 10,000 lamports. If the payer has less, `422 insufficient_sol` is returned and no transaction is returned. If the fee cannot be read, `503 chain_unavailable`. A swap order whose Jupiter build reports insufficient SOL gets the same `insufficient_sol` code.

## Swap sizing against the worst case (approved decisions)
For invoice swaps the requote loop compares the worst case output with the invoice minimum, not the quoted `outAmount`. Worst case is the lower of Jupiter's `otherAmountThreshold` and `outAmount - ceil(outAmount * slippageBps / 10000)`. If the order has neither value the order is refused (`422 quote_unprotected`). The slightly larger input is paid for by the payer; any surplus on fill is an overpayment recorded as excess. The bound is still at most 4 quotes and 25 seconds.

## Token-2022 transfer fee tokens (approved decisions)
Off by default (`TOKEN_2022_TRANSFER_FEE_SUPPORT=false`): a token with a transfer fee is rejected as unsupported in the portfolio, search, eligibility and order creation. On: the fee is read from the mint (higher of the old and new schedule when the change is at most one epoch away, capped at the maximum fee) and added on top of the amount sent. Plain pay sends `grossAmountForNet(net)`. Invoices size the gross amount in the loop with the quote output scaled by `(gross - fee) / gross`. This is conservative whether or not Jupiter's quote already includes the fee, so the payer may overpay by the fee. A live check is required before turning it on (MAINNET_ACCEPTANCE.md, Q). A per token switch to skip the add-on does not exist yet; it is a code follow-up if the live test shows the quote includes the fee.

## Address recipients, Send as is, Solana Pay transfers (2027-01-10)
- **Address recipient:** `POST /api/recipients/resolve` returns a signed `adr_` reference (10 minutes). The order route takes `addressReference`, exactly one target. Safety rules: nonexistent or System owned non-executable accounts only. Fails closed, rechecked at order creation.
- **Send as is** (router `direct_token`): direct transfer of the chosen token (SPL with create-idempotent recipient token account paid by the payer, or native System transfer for SOL, keeping fee, margin and rent exempt reserve). No Jupiter route. `payments.output_usdc_value` holds token base units. Verification requires finalized, correct mint, program and recipient token account, exact amount (fee tokens: at least the planned amount), payer debit capped at gross. Reasons `amount_mismatch`, `no_amount_received`.
- **Send as is gate:** the payer's choice is never changed silently. When Send as is is requested and the server cannot support it (migration `20261231000000_embedded_wallets.sql` not applied, or the check failed), `POST /api/payments/order` answers 409 `send_as_is_unavailable` and builds nothing, with or without references or a memo. The checkout shows the "Recipient gets" control only when the server page reports Send as is as available, and then sends an explicit `recipientGets` (`convert_usdc` when the control is hidden). The review for Send as is shows "Recipient gets" as the exact token amount and symbol (for example 0.0188 SOL) and no swap rows (slippage, price impact, swap fee, route, minimum after slippage, recipient USDC account).
- **Convert to USDC:** the existing swap path.
- **Solana Pay transfer request:** `POST /api/payments/transfer-request` resolves recipient, token, exact base units and balance. References are read-only non-signer keys on the transfer instruction, the memo is a Memo program instruction placed first. Transaction requests are refused. To verify against docs.solanapay.com (unreachable from the sandbox).
- **Refunds:** refused by the app for a non-USDC output. SQL `create_refund` refuses it too.

## Embedded wallet signing (Openfort, 2027-01-11, D-39)
- **Sign only.** Paydeck builds every transaction on the server. For an embedded wallet the browser calls `provider.signTransaction({ messageBytes })`, takes the base58 signature (a 65 byte value is trimmed to 64), checks it with Ed25519 against the wallet address, and writes it into that address's signature slot of the existing transaction. The message and any other signature slot (a partially signed JupiterZ order) are left unchanged (`src/lib/wallet/embedded-tx.ts`). SIWS proofs use `provider.signMessage`.
- **All flows use the one Checkout path:** Jupiter `/execute`, direct USDC, Send as is (direct token), and Solana Pay transfers. The signed transaction then goes to `POST /api/payments/execute` and the server submits it. Guests and external wallets are unchanged (guest invoice checkout is external wallet, USDC only).
- **Order with the passkey check on:** passkey confirmation first, then wallet signing, then execute. The assertion is sent as the `passkey` body field.
- **Refund by an embedded merchant:** `POST /api/refunds/[reference]/submit-signed`. The browser sends only the signed transaction. The server rebuilds the two possible messages from the stored refund (with or without create-recipient-ATA), requires the signed message to be byte for byte equal to one of them, requires exactly one required signature that verifies for the merchant wallet, records the signature first, then submits through the server RPC (never a public browser RPC). The normal finalized commitment independent verification decides the outcome. Refund rules are unchanged (amount, destination is the verified payer wallet, refundable limit, USDC only, `create_refund` refuses `direct_token`). If sending fails the route returns 502 `send_failed`, the refund stays submitted and reconciliation fails it after blockhash expiry. External wallets keep sign and send plus `/verify`.
- **Network fees:** paid by the person (no sponsorship).
- **Quota:** a 402 or 429 from Openfort (anywhere in the error cause chain) stops signing with the unavailable text. No retry and no other signer.

## Order binding when a wallet adds instructions (D-44, D-45)
- Execute compares the signed message with the ordered message. Exact bytes are accepted for every payment. A direct transfer (`direct_usdc`, `direct_token`) is also accepted when the wallet only added read-only Lighthouse assertion instructions (see SECURITY.md). Jupiter swap orders must match exactly.
- Failed checks are logged (`execute_order_binding`: `request_id`, `message_bytes` or `signer_missing`). The payer sees "This payment was updated. Review it again before sending." for a request id mismatch and "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again." for a message or signer problem. Nothing is resubmitted automatically.
- The phone return flow creates its own order after connect and signs and submits that order's reference and request id only. The order made at review is not used.
- D-45: Convert to USDC swaps from metis, dflow and okx are accepted the same way, including lookup tables (entries must be unchanged). The modified, fully signed transaction goes to Jupiter `/execute`. If `/execute` refuses without sending, the same bytes go once through the server RPC. The path is stored as `submissionPath` in the execute evidence. A modified JupiterZ swap is refused with "Your wallet added extra checks this route does not allow. Try again; Paydeck will pick a different route." and the next order for that payer excludes `jupiterz` for 10 minutes. Invoice swaps keep the worst-case sizing check before submission. A failed assertion makes the payment failed.

## Wallet signing across wallets and platforms (D-46)
- All payments (Pay, Send as is, Convert, invoices, guest checkout, Solana Pay) end in `executePayment` and use the same comparison, on the extension, in-app browser and deeplink paths alike.
- Accepted wallet additions: read-only Lighthouse instructions (D-44, D-45) and ComputeBudget limit and price within caps (limit at most 1,400,000 units, limit times price at most 5,000,000 lamports). Paydeck adds no ComputeBudget instruction. JupiterZ accepts no change.
- Refused with nothing sent and "nothing was charged": replaced blockhash, other programs, reordered or edited instructions, changed version, signers or lookup table entries. Payment stays `awaiting_signature`.
- Embedded refunds still require exact bytes. External refunds are verified from finalized balances, extra instructions do not matter, and a different blockhash goes to review.
- A wallet reported signature is recorded and reconciled from chain. An on-chain failure is `failed` with a reason and is never resubmitted or paid twice.
- Refusals are logged as `wallet_signing_refused` with wallet name, platform, flow and rule.

## Pay with a token from the Tokens page (tokens-pay-button)
- The Tokens page links each held, active row to `/app/pay?token=<mint>`. The Pay page accepts the query only as a base58 address of exactly 32 bytes and ignores anything else. The recipient step is unchanged: the token is not a recipient, nothing is skipped or prefilled, and the preference is kept while the recipient is entered and across the review Back behavior (Checkout stays mounted).
- When the portfolio loads, Checkout selects the token if it is held and active, then runs the existing `/api/tokens/eligibility` check for it (nominal 1 USDC, no amount exists yet; Send as is when that is the account default). A rejection for a reason other than INSUFFICIENT_BALANCE, a missing token or an inactive row keeps USDC and shows one note with the existing reason text. A failed or unavailable check keeps the token, and the normal check after the amount is entered reports it.
- A token that cannot cover the amount stays chosen with "Not enough <token>. Choose another token." and Review payment disabled (it no longer reverts to USDC). Opening the token modal reloads `/api/tokens`, so a top up is picked up.
- Normal Pay only. Invoice and guest checkout, orders, eligibility rules, verification and provider calls are unchanged. The server still checks balance and eligibility when the order is created.

