# Jupiter Swap Integration

## Scope

Use Jupiter Swap API V2 `/order` and `/execute` for token-to-USDC payment execution. Jupiter is not a source of market data, token discovery, price, liquidity, volume, or metadata.

Official documentation: https://dev.jup.ag/docs/

## Selected flow

1. Backend validates payer, recipient, invoice/request context, token eligibility, and USDC destination.
2. Backend requests a Jupiter `/order` with:
   - input mint,
   - configured USDC output mint,
   - input amount,
   - payer as taker,
   - recipient wallet as `receiver`,
   - other parameters required by the current documented schema.
3. Backend validates the response and quote validity metadata.
4. UI presents the expected output, fee details, price impact, slippage, network fee, and ATA rent if relevant.
5. Payer signs the returned transaction in their connected wallet.
6. Client sends signed transaction and `requestId` to the backend.
7. Backend invokes `/execute`.
8. Backend records signature and state, then independently verifies on-chain transaction.
9. Backend marks payment/invoice final only after required on-chain checks and finality.

## Receiver behavior

The documented receiver flow sends non-SOL output to the receiver's associated token account. If the receiver USDC ATA does not exist, Jupiter may include the ATA creation instruction in the transaction. Verify current documentation and actual transaction behavior before implementation.

Receiver is a wallet address, not an ATA address, and must differ from the taker. Do not assume every routing backend remains available when receiver is set. The documented behavior may restrict some routers while allowing others; verify current docs.

## ExactIn only

The selected `/order` flow is ExactIn. Do not promise exact-output behavior. The merchant receives the full actual USDC output. Invoice settlement compares actual output with the invoice's configured minimum acceptable amount.

## Quote validity

Jupiter order transactions have short validity windows. Respect documented `lastValidBlockHeight` or RFQ expiry fields. `expireAt` is documented only as a string, "Quote expiration timestamp for RFQ swaps", with no unit or format. Paydeck accepts a string or number holding Unix seconds or milliseconds (below 1e12 is seconds), or an ISO 8601 string. Anything else is refused as `bad_expiry`. A time already in the past is `quote_expired`: the quote is requested again, at most 2 extra times, then the payer sees "The swap quote expired. Try again." The behavior for the real unit was not verified against live JupiterZ. Do not hardcode a fixed quote lifetime or submit stale transactions. Rebuild order if expired before signing.

## API rate limits

Previously documented free-tier guidance included a general API key rate limit around 1 request/second, keyless access around 0.5 requests/second, and a separate `/execute` bucket. These are not permanent guarantees. Verify current official limits and configure:
- server-side throttling,
- queueing,
- bounded retry,
- 429 handling,
- user-friendly busy/retry state,
- request correlation and idempotency.

Use an API key only if a genuinely free/no-card option is available and permitted. Keep it server-side.

## Fees and cost disclosure

The interface must disclose:
- Jupiter swap/platform fee where present,
- fee mint and fee amount,
- other route costs disclosed by quote,
- price impact,
- slippage,
- Solana network fee,
- ATA rent if recipient ATA creation is needed,
- total estimated sender cost.

Jupiter order data may include fee-related fields such as `feeBps`, `feeMint`, and platform fee details. Verify exact response fields against current docs and validate real orders. Some fees may be denominated in a token other than the input token. Do not claim every fee is deducted from the input token.

## ATA rent

- Sender funds SOL rent when recipient USDC ATA is missing, if the constructed transaction requires it.
- Jupiter may add the ATA creation instruction.
- Query `getMinimumBalanceForRentExemption` dynamically; never hardcode a rent amount.
- Recipient owns the created ATA. Rent is generally recoverable by the ATA owner if the account is later closed; it is not automatically returned to the sender.
- Show the rent requirement before signing.
- Verify the ATA was created and the USDC transfer occurred.
- No paid ATA service is required.

## Slippage and impact

Use Jupiter's current recommended RTSE behavior where supported. Do not override fixed slippage without a documented reason. Distinguish slippage from price impact and market-price deviation.

## Error handling

Handle:
- invalid or unsupported mint,
- no route,
- route/quote expiry,
- price impact above threshold,
- insufficient input token,
- insufficient SOL for network fee or ATA rent,
- wallet rejection,
- transaction simulation failure,
- `/execute` timeout or ambiguous response,
- rate limiting,
- RPC verification delay,
- transaction failure,
- duplicate submission.

An ambiguous timeout is not proof of failure. Preserve signature/request identifiers and reconcile before allowing another payment attempt.

## Boundary reminder (checkpoint 3)
Jupiter is used only for executable routing, orders and execution. It supplies no token discovery, no price, no liquidity or volume and no token metadata. `checkRoute` now also returns the route's `outAmount` so eligibility can compare the net USDC output with the settlement minimum. A route that does not exist (4xx) means the token is ineligible for that payment, not that it is hidden from the portfolio.

## Automatic invoice input calculation (checkpoint 4)

Authenticated invoice checkout never asks the payer for an amount. The server derives it from the invoice (`src/lib/payments/invoice-calc.ts`, called from `buildOrder` in `src/lib/payments/service.ts`).

What the docs allow. `/order` is ExactIn only: `amount` is the INPUT amount in base units, the response reports `outAmount` and `otherAmountThreshold`. No ExactOut or "at least X out" request exists, and none is used or invented. Jupiter therefore cannot guarantee an output. Sufficiency is judged on the returned order's `outAmount`, which is a quote time figure, not an executed result.

Algorithm (bounded):
1. Gate the token with a fresh CoinGecko snapshot (re-fetched, at most 2 minutes old, otherwise `PRICE_STALE`) and the RPC mint inspection. Read the spendable balance.
2. Initial estimate: `ceil(minimumUSDC * 10^decimals / price)` with integer decimal math (`estimateInput`). No buffer. CoinGecko seeds the estimate only.
3. If the estimate already exceeds the spendable balance, stop (`INSUFFICIENT_BALANCE`, no Jupiter call).
4. Request ExactIn `/order` (taker and receiver set, no `slippageBps`, no `swapMode`). Validate the order (mints, amount, taker, recipient ATA in the transaction, expiry). The recipient ATA may be a static key or loaded from an address lookup table of a v0 message. Tables are read through the server RPC, and a table that cannot be read refuses the order (`lookup_table_unresolved`).
5. Compare the worst case USDC (below) with the minimum acceptable USDC. Sufficient: stop. For a Token-2022 transfer fee token (flag on) the gross input is the amount sent and the output is scaled by `(gross - fee) / gross`.
6. Short: next input = `ceil(input * minimum / expected)` (the measured shortfall ratio, at least +1 base unit). If it exceeds the spendable balance, stop (`INSUFFICIENT_BALANCE`).
7. At most `MAX_QUOTES = 4` `/order` calls (1 initial and 3 requotes) and a 25 second shared budget per request. Exhausted: `422 quote_below_minimum`, no payment row and no transaction is returned.

Rate limits. The Jupiter client already serialises `/order` calls and spaces them (2 s keyless, 1 s with a key), retries a 429 at most twice using `x-ratelimit-reset`, then fails as `503 busy`. The calculation adds no retries of its own. Keyless, 4 quotes take roughly 6 to 8 seconds of spacing. `/execute` is a separate bucket and is never retried after a timeout.

Worst case sizing. The compared figure is the lower of `otherAmountThreshold` and `outAmount - ceil(outAmount * slippageBps / 10000)` from the order response, so a fill at the slippage limit still meets the minimum. If the response has neither field the order is refused (`quote_unprotected`). Both fields are read from the documented `/order` response (`order.md`); their presence and values on live responses are NOT VERIFIED.

USDC to USDC never calls Jupiter: signed in and guest payers use a direct transfer (D-24).

Slippage. `slippageBps` is not sent, so Jupiter's RTSE (real time slippage estimator, applied at order time per `oe.md`) decides it. The response `slippageBps` and `otherAmountThreshold` are shown. Sizing uses the worst case figure above, so a fill at the slippage threshold still meets the minimum. Whether the executed output matches is only known from finalized verification.

Transfer fee tokens: whether the Jupiter quote already includes a Token-2022 transfer fee is NOT VERIFIED. The server adds the fee on top (conservative) only when `TOKEN_2022_TRANSFER_FEE_SUPPORT` is true. Live check: MAINNET_ACCEPTANCE.md, Q.

Limitations: proportional scaling assumes output grows roughly linearly with input; large price impact can need all 4 quotes or fail. Two quotes for the same input can differ, so the final order is the only truth. Not verified against live Jupiter or CoinGecko.

## Wallet modified transactions (D-45)
- The docs do not say whether `/execute` accepts a signed message that differs from the `/order` transaction. They list `-3` "Invalid message bytes". Paydeck therefore treats acceptance as unknown.
- A modified aggregator swap (metis, dflow, okx) that passes the structural check by effect (see SECURITY.md and D-47) is sent to `/execute`. If `/execute` rejects it or reports a not sent code, the identical signed bytes are sent once through the server RPC. An ambiguous `/execute` result is never resent.
- A modified JupiterZ swap is refused, because the market maker signed the original message. The next `/order` for that payer adds `excludeRouters=jupiterz` for 10 minutes. The routing matrix keeps metis, dflow and okx eligible with that parameter.

## Wallet added ComputeBudget (D-46)
- A wallet that changes a ComputeBudget limit or price in a metis, dflow or okx swap, or adds one where the order has none, is accepted when the limit is at most 1,400,000 units and limit times price is at most 5,000,000 lamports. Every other ordered instruction must be unchanged in effect (lookup tables may be repacked, see D-47). The modified, fully signed swap follows the D-45 submission path.
- JupiterZ (RFQ) still refuses any change because the market maker signed the original message. Orders keep `excludeRouters=jupiterz` after a refusal for that payer.
- Paydeck requests v0 transactions only. Version 1 is rejected by the parser (and not every wallet can sign v1).
- Unverified: live Jupiter `/execute` behavior with a message whose budget instructions changed.

## Lookup tables repacked by the wallet (D-47)
- A wallet may recompile the v0 message when it adds instructions, which changes the lookup table section and the packing of accounts. Paydeck resolves both messages to real addresses using table contents it reads itself through its Solana RPC, and accepts the message when every ordered instruction is unchanged in effect and the additions pass the allowlist (see SECURITY.md). If a table cannot be read or parsed the message is refused and nothing is sent.
- Jupiter's own ordered instructions (ComputeBudget, setup such as an idempotent output token account creation and SOL wrapping, the swap, cleanup) must all be present unchanged. An Associated Token Account creation added by a wallet is not allowed.
- Unverified: whether `/execute` accepts a message whose lookup tables were repacked, and a real Phantom Convert after this change.

## Route set by wallet (D-48)
- The order request may carry `signingWallet` (catalog id or `embedded`, untrusted). For `phantom` the server calls `/order` with `excludeRouters=jupiterz`, because a JupiterZ order is market maker signed and cannot carry the assertions Phantom adds. metis, dflow and okx stay eligible. Other wallets, a missing value and an invalid value keep all routes. Nothing else in the request changes (taker, receiver, amount).
- The D-45 exclusion for 10 minutes after a refused JupiterZ order stays as a fallback for any wallet. Each order logs `jupiter_route_decision` (wallet, whether jupiterz was excluded, reason).

## Detecting the wallet and the Send check (D-49)
- Review sends `signingWallet` from the single injected wallet that already has the verified address authorized (accounts list, no popup), else the remembered wallet. With no valid value the server uses the wallet app the account was linked with (`wallet_standard_name`). Only Phantom changes the route set (`excludeRouters=jupiterz`).
- At Send, a Phantom signer with an order whose `router` is `jupiterz` is not opened. The client requests a fresh order with `signingWallet=phantom`, drops the old one, and asks the payer to press Send again. The D-45 fallback stays.
