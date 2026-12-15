# Product Requirements


## Product identity

**Name:** Paydeck

Paydeck is a non-custodial Solana payment application for personal and merchant payments. The product name is brand identity only; all capabilities and constraints are defined by the requirements below.

## 1. Product vision

A universal, non-custodial Solana payment application for personal and merchant payments. A payer can use an eligible token they hold while the recipient receives USDC directly into their verified connected wallet.

## 2. Account types

One account supports one of two account types:
- **Personal:** send, receive, scan QR, generate a permanent receive QR, view payment activity.
- **Merchant:** all personal capabilities plus business profile, invoice creation, invoice links/QRs, sales dashboard, payment records, and merchant-initiated refunds of invoice payments.

A Personal account can upgrade to Merchant without creating a second account. The upgrade is one way and is offered only in Settings (Account type, "Switch to Merchant", with a "Switch to Merchant? This can't be undone." confirmation). A Merchant cannot go back to Personal, and the database refuses it. All accounts have a unique username and one connected wallet. That wallet is also the USDC settlement wallet; there is no separate settlement wallet.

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

Payer rules added with the approved decisions (D-23 to D-31): a signed in payer who pays in USDC sends a direct USDC transfer (no swap, no route checks), and the payer's SOL balance must cover the network fee and any recipient account rent or the order is refused. Swap payments for invoices are sized so that the worst case output after slippage still meets the invoice minimum. Token-2022 tokens that charge a transfer fee are unsupported unless the server setting `TOKEN_2022_TRANSFER_FEE_SUPPORT` is turned on after a live test. Each account has a preferred display currency (NGN, USD or EUR, default USD) used for estimates across the app; USDC amounts stay exact and primary. The wallet portfolio shows the top 50 tokens by value (up to 300 mints priced per load) with the rest behind "show more". The public landing page has no scanner and asks for no camera access.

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
- Refunds exist only for merchant invoice payments. A Personal account never sees a Refund button, and a Normal Pay payment (no invoice) cannot be refunded, including one a merchant received.
- Merchant can separately initiate a full or partial refund of an invoice payment as a new USDC transaction.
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

Guest checkout is the only exception to "log in to use Paydeck", and it applies only to a valid merchant invoice.
- A signed out visitor on `/i/<reference>` (link or QR) sees two options: **Pay as guest** and **Login / Sign up**. Login / Sign up returns to that same invoice (not the dashboard) and gives the full multi-token checkout.
- Guest does not need an app account, email, username, or profile. No account is created and no wallet is linked to anything.
- Guest connects a normal external Solana wallet. The wallet signs.
- Guest pays in **USDC only**, as a direct SPL transfer built on the server. There is no swap and Jupiter is not called.
- The invoice reference is the only identifier in the URL and is unguessable. The server resolves the invoice and its immutable recipient wallet snapshot. The guest cannot change the recipient, amount, currency, identity, tolerance or status.
- Before signing, the guest sees the merchant name, the recipient wallet and the exact amount.
- The server checks that the invoice is payable (exists, not expired, cancelled or paid) and that the guest wallet holds enough spendable USDC.
- Submission and verification use the same engine as account payments: idempotency, duplicate-signature protection, finalized on-chain verification before Paid.
- After success the guest sees a confirmation and can open a secure receipt link. An optional "Create a Paydeck account" link does not interrupt the payment and never links the guest wallet automatically.
- Guest cannot access dashboards or history, create invoices, use Normal Pay, username payments (`/u/<username>`), personal QR destinations or invoice management. All of these require login.
- Unknown, malformed, draft, expired, cancelled, paid, underpaid and processing invoices show one identical "not available" state, so references cannot be enumerated.

The invoice reference is unique and bound to the merchant's verified wallet. Never trust a destination address or amount supplied by the guest client.

## 8a. Return after login or signup

An unauthenticated visitor on a protected page is sent to login with a validated `next` destination and returns to exactly that page after login or signup (email confirmation included). Destinations are an allowlist of internal paths (`/app/**`, `/i/<invoice>`, `/u/<username>`, `/receipt/<payment>`) with a few safe query keys. Absolute, protocol-relative, backslash, encoded and unknown destinations fall back to `/app`. After auth the destination page reads fresh server data. No quote, order or unsigned transaction survives login.

## 9. QR codes and payment links

- Permanent receive QR for both account types.
- Merchant invoice-specific QR and payment link.
- QR encodes an application URL with username or invoice reference.
- Paydeck's own QR must not encode a raw wallet address or Solana Pay URI. The scanner may read both (D-37).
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

- Solana Pay beyond reading transfer requests in the scanner (revised by user decision, D-37).
- Custom Solana program.
- Custodial wallets. Optional embedded wallets from Openfort are in scope by user decision (D-36); Paydeck never holds or sees keys on its server.
- Bank transfers, bank accounts, or manual invoice settlement.
- Partial invoice payments and invoice top-ups.
- Automatic refunds.
- Guest P2P payments or guest account features.
- Multiple wallets per account or separate settlement wallet.
- Guaranteed support for all Token-2022 extensions.
- Coinbase Wallet.
- Telegram Mini App as a required launch feature. Backend APIs should remain reusable by a future Telegram frontend, but Telegram is optional and only if time permits.

## 13. Embedded wallets, address recipients and Send as is (2027-01-10)
- Onboarding offers Create a wallet (embedded) or Connect my wallet. The feature is hidden unless configured.
- Normal Pay accepts a username or a safe Solana address. Recipient gets: Send as is (default) or Convert to USDC, default set in Settings.
- The scanner accepts a plain address and Solana Pay transfer requests.

Openfort embedded wallets (2027-01-11, D-36, D-39, D-40):
- Provider is Openfort. The person signs in once with Paydeck (Supabase). There is no second login. A wallet is created only when the person chooses Create a wallet.
- Onboarding shows two buttons, neither highlighted: "Create a wallet", a line "OR", "Connect my wallet". Personal and Merchant accounts can use either. One wallet per account.
- Recovery is a passkey by default. A password is the fallback when the browser has no passkey PRF support, or when the person chooses "Create a wallet with a password instead" after another passkey failure. Automatic recovery is not used.
- Deposit screen with address and QR. Export key in Settings. Replacing a wallet warns that funds must be moved out first.
- Users pay their own network fees. Fee sponsorship is off. There are no spending limits.
- Plan limit: the Openfort free plan allows 2,000 operations a month and stops hard with a 402. Paydeck then shows "Paydeck wallet signing is unavailable right now. Try again later." and offers no fallback signer.
- Optional Paydeck passkey confirmation at Send (embedded wallets only, off by default). It protects the Send action in Paydeck, not the key.
- The whole feature is hidden unless the Openfort keys are set and the database migrations are applied.
