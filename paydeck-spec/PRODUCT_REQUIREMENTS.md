# Product Requirements


## Product identity

**Name:** Paydeck

Paydeck is a non-custodial Solana payment application for personal and merchant payments. The product name is brand identity only; all capabilities and constraints are defined by the requirements below.

## 1. Product vision

A universal, non-custodial Solana payment application for personal and merchant payments. A payer can use an eligible token they hold while the recipient receives USDC directly into their verified connected wallet.

## 2. Account types

One account supports one of two account types:
- **Personal:** send, receive, request, scan QR, generate a permanent receive QR, view payment activity.
- **Merchant:** all personal capabilities plus business profile, invoice creation, invoice links/QRs, sales dashboard, payment records, and merchant-initiated refunds.

A Personal account can upgrade to Merchant without creating a second account. All accounts have a unique username and one connected wallet. That wallet is also the USDC settlement wallet; there is no separate settlement wallet.

## 3. Onboarding

Five-step onboarding with a visible stepper:
1. Email and password signup.
2. Email verification.
3. Choose a unique username.
4. Select Personal or Merchant using clear selectable cards.
5. Connect and verify one Solana wallet using an off-chain signed challenge.

Wallet connection is mandatory during onboarding. Wallet ownership proof must not require a payment transaction. Email verification is required before normal account access.

## 4. Authentication

Supported login methods:
- Email + password.
- Username + password.
- Connected wallet using Sign In With Solana (SIWS).

Supabase Auth uses email/password as the canonical credential. For username/password, the server securely resolves the username to the auth email and then uses Supabase Auth. Do not expose email addresses or reveal whether a username exists. Apply rate limits and uniform error responses.

Wallet login is available only for a wallet already linked to an account. It must not create accounts or bypass email verification. Wallet challenges are short-lived and single-use. Verify domain, nonce, expiry, and signature server-side.

Changing a linked wallet requires fresh ownership proof. A wallet may be linked to only one account.

## 5. Payments

Both Personal and Merchant accounts may pay any other account type:
- Personal → Personal
- Personal → Merchant
- Merchant → Personal
- Merchant → Merchant

Username is an identity and recipient-resolution mechanism, not a wallet address. The backend resolves the recipient username to the verified wallet. The client must never select or override the destination wallet for a username payment.

Payer enters a username or scans an app QR, enters an amount in a supported currency, selects an eligible token, reviews the quote and fee breakdown, connects/signs with their wallet, and submits the transaction.

Payments may be denominated in fiat or token quantity. Fiat is the default amount-entry mode.

## 6. Normal Pay and Merchant Invoices

Paydeck has two ways to pay. Normal Pay: a signed-in payer pays a Paydeck user by username or QR. Merchant Invoices: a Merchant creates an invoice and any payer (including a guest) pays it. There is no separate payment request feature.

Invoice rules: Merchants only (a Personal account cannot create or manage invoices); expiry 15 minutes, 1 hour or 24 hours, default 15 minutes; one successful transaction per invoice, no partial payments, no top-up of an Underpaid invoice; overpayment is accepted and the received amount and excess are recorded; the recipient wallet is a snapshot that cannot change; the minimum acceptable USDC is `ceil(target * (10000 - bps) / 10000)` with `INVOICE_SETTLEMENT_TOLERANCE_BPS` an integer 0 to 100 (default 50). Refunds are a separate merchant-signed USDC transaction that references the original payment.

## 7. Merchant profiles and invoices

Merchant profiles contain business-facing information needed for checkout and dashboard display. Avoid collecting unnecessary personal data.

Invoices:
- Denominated in NGN, USD, or EUR.
- Customer can pay with any eligible supported Solana token.
- Each invoice must be paid in one successful transaction.
- No partial-payment aggregation and no top-up.
- Merchant receives the full USDC output of the swap, not an exact-output amount.
- If received output meets the invoice's configured minimum acceptable settlement amount, status becomes Paid.
- If transaction succeeds but output is below the minimum, status becomes Underpaid. Funds remain with the merchant. The invoice cannot be topped up.
- Overpayment is accepted; full output goes to merchant.
- Merchant can separately initiate a full or partial refund as a new USDC transaction.
- No automatic refunds.
- No manual invoice settlement and no bank-transfer support.

Invoice states:
- Draft
- Awaiting Payment
- Processing
- Paid
- Underpaid
- Expired
- Cancelled

Expiry options: 15 minutes, 1 hour, or 24 hours. Default: 15 minutes. If a transaction was submitted before expiry, it must still be reconciled even if the invoice subsequently expires.

A successful transaction consumes the invoice, including an Underpaid transaction. Do not permit a second payment against it.

## 8. Guest invoice checkout

Guest checkout is available only for merchant invoices.
- Guest does not need an app account, email, username, or profile.
- Guest connects a normal external Solana wallet.
- The invoice reference resolves server-side to the invoice and merchant's verified wallet.
- Guest selects an eligible token, reviews the payment, signs, and submits.
- Jupiter routes the swap to USDC and sends output directly to the merchant wallet.
- Backend independently verifies the transaction and updates the invoice.
- Guest may see a payment confirmation.
- Guest cannot access dashboards/history, create invoices, or send username-based P2P payments.

The invoice reference is unique and bound to the merchant's verified wallet. Never trust a destination address supplied by the guest client.

## 9. QR codes and payment links

- Permanent receive QR for both account types.
- Merchant invoice-specific QR and payment link.
- QR encodes an application URL with username or invoice reference.
- QR must not encode a raw wallet address or Solana Pay URI.
- QR links open a clear recipient/payment screen and resolve all sensitive payment details server-side.
- Public invoice links must not reveal private account information.

## 10. Token eligibility

A token is eligible only if all checks pass:
- Valid Solana mint address matched to CoinGecko data.
- Reliable and sufficiently fresh CoinGecko price.
- Relevant pool liquidity at least USD 50,000.
- 24-hour trading volume at least USD 10,000.
- An executable Jupiter route to USDC exists.
- Price impact preference: at most 0.5%.
- Warn from above 0.5% through 1%.
- Reject above 1%.
- Recheck at payment time using the actual payment size.
- Supported Token-2022 extension profile; see `TOKEN_2022_POLICY.md`.

Passing these checks is not a guarantee that a token is legitimate, safe, or free from malicious behavior.

## 11. Supported fiat currencies

Initial currencies:
- NGN
- USD
- EUR

These are invoice/amount denomination and display currencies, not payment tokens. Confirm CoinGecko endpoint currency support individually. Some on-chain market endpoints may return USD values; convert using supported CoinGecko fiat-rate data when required.

## 12. Out of scope for v1

- Solana Pay.
- Custom Solana program.
- Custodial or app-generated wallets.
- Bank transfers, bank accounts, or manual invoice settlement.
- Partial invoice payments and invoice top-ups.
- Automatic refunds.
- Guest P2P payments or guest account features.
- Multiple wallets per account or separate settlement wallet.
- Guaranteed support for all Token-2022 extensions.
- Coinbase Wallet.
- Telegram Mini App as a required launch feature. Backend APIs should remain reusable by a future Telegram frontend, but Telegram is optional and only if time permits.
