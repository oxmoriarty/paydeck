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

Jupiter order transactions have short validity windows. Respect documented `lastValidBlockHeight` or RFQ expiry fields. Do not hardcode a fixed quote lifetime or submit stale transactions. Rebuild order if expired before signing.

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
