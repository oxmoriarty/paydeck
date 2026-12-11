# Authentication and Wallet Ownership

## Signup

1. Client submits email/password to Supabase Auth.
2. Supabase sends verification email using configured Gmail SMTP.
3. User verifies email.
4. User selects unique username and account type.
5. User connects wallet.
6. Backend issues short-lived ownership challenge.
7. Wallet signs a domain-bound message.
8. Backend verifies signature, nonce, domain, expiry, and intended purpose.
9. Backend stores one verified wallet for the account.
10. User enters the application.

Do not let users bypass email verification by connecting a wallet.

## Username login

- Normalize username consistently.
- Resolve username to auth email only on the server.
- Use Supabase Auth to authenticate with resolved email and submitted password.
- Return generic errors that do not reveal whether the username exists.
- Apply IP/account rate limits and abuse detection.
- Never send the resolved email to the browser or logs.

## SIWS wallet login

- Only wallets already linked to an account may sign in.
- Generate cryptographically secure random nonce.
- Bind message to expected domain, URI, chain/network, issued-at, expiry, and nonce according to the current SIWS specification.
- Challenge is short-lived and single-use.
- Verify signature server-side against the wallet public key.
- Consume challenge atomically to prevent replay.
- Create a secure application session only after successful verification.
- Wallet login must not create a new profile or bypass verified email.

## Wallet connection and signing

Wallet connection alone is not proof of ownership. Require a signed challenge.
- Never request seed phrase or private key.
- Do not send unsigned transaction data to a wallet without a clear user action.
- Display transaction intent, recipient, output asset, fees, and amount before signing.
- Rebuild the quote if its validity window has elapsed.
- Reconnect and request a fresh order if disconnected before signing.
- If transaction was signed/submitted, continue reconciliation rather than treating disconnection as failure.

## Refund signing and wallet compatibility matrix

Researched 2026-12-10 UTC from official vendor documentation. "Documented" means the vendor docs describe the capability. "Tested" means a person ran it in a real wallet. **Nothing has been tested.** No wallet or credentials exist in the build environment, so every Tested cell is `Not tested`.

Refund method: Paydeck needs the Wallet Standard feature `solana:signAndSendTransaction` on the merchant wallet. The server builds an unsigned USDC TransferChecked, the merchant wallet signs and broadcasts it, and the server verifies the finalized transfer by RPC inspection. A wallet that only offers `solana:signTransaction` is reported as `sign_only` and is refused with an actionable error. Reason: signing without sending would need either a server relay or a client broadcast path, and the first is forbidden (no RPC signing relay, no custody) while the second does not exist in the integration. Detection code: `src/lib/wallet/refund-capability.ts`. A wallet is never substituted for another.

| Wallet | Priority | Vendor documentation (checked 2026-12-10) | Connection | Authentication (SIWS/message) | Transaction signing | Refunds |
|---|---|---|---|---|---|---|
| Phantom | Mandatory | [Sending a transaction](https://docs.phantom.com/solana/sending-a-transaction) documents `signAndSendTransaction` and signing without sending. [Wallet Standard](https://docs.phantom.com/developer-powertools/wallet-standard) states that `solana:signTransaction` and `solana:signAndSendTransaction` are separate features and a wallet can advertise one and omit the other. | Documented, not tested | Documented (message signing), not tested | Documented, not tested | Documented (send), not tested |
| Solflare | Mandatory | [Solflare developer docs](https://docs.solflare.com/solflare/technical/integrate-solflare) list SignAndSendTransaction and SignTransaction provider methods (deeplink section). The fetched pages did not state the Wallet Standard feature list. | Not confirmed in docs fetched, not tested | Not confirmed, not tested | Documented (provider methods), not tested | Not confirmed for Wallet Standard, not tested |
| Jupiter Wallet | Target | [Jupiter user docs](https://docs.jup.ag/) describe the wallet for users. No dapp signing or Wallet Standard feature documentation was found. | Not documented, not tested | Not documented, not tested | Not documented, not tested | Not documented, not tested |
| Backpack | Target | [Backpack docs](https://docs.backpack.app/) list SignAndSendTransaction and SignTransaction (deeplink section). No Wallet Standard feature list found in fetched pages. | Not confirmed, not tested | Not confirmed, not tested | Documented (provider methods), not tested | Not confirmed for Wallet Standard, not tested |
| Trust Wallet | Target | [Trust Wallet developer docs](https://developer.trustwallet.com/) state Solana support for the wallet. No Solana dapp signing or Wallet Standard feature documentation was found. | Not documented, not tested | Not documented, not tested | Not documented, not tested | Not documented, not tested |

## Supported wallet set and mobile connection

Status: **implemented, untested on device.** No real wallet, phone or browser extension exists in the build environment. Nothing below is verified.

Approved wallets: Phantom (mandatory), Solflare (mandatory), Jupiter Wallet, Backpack, Trust Wallet. The catalog is `src/features/wallet/supported-wallets.ts`. `listWallets`, `listPayingWallets` and `listRefundWallets` in `src/features/wallet/wallet-standard.ts` keep only wallets whose registered Wallet Standard `name` exactly equals a catalog name (case sensitive, no substring match), after the existing feature checks. MetaMask, OKX Wallet and any other wallet are never listed. Registered names `Phantom`, `Solflare` and `Backpack` are the vendors' product names. `Trust` / `Trust Wallet` and `Jupiter` / `Jupiter Wallet` are accepted because the exact registered string was not confirmed from the docs fetched on 2026-12-10, so both likely forms are allowed. Confirm each name on a real install and tighten the list.

Mobile approach: Chrome on Android has no injected Wallet Standard wallets, so nothing is detected there. The shared component `src/features/wallet/wallet-picker.tsx` replaces the old dead-end notice in signup, login, replace wallet, recover wallet, checkout and refunds. For each approved wallet that was not detected it shows:

| Context | Action |
|---|---|
| Mobile user agent and wallet has a documented browse link | "Open in <Wallet> app": opens the current page (origin, path and query, URL-encoded, no hash) inside the wallet in-app browser, where the wallet injects its Wallet Standard provider |
| Otherwise | "Get <Wallet>": install page, opens in a new tab with `rel="noopener noreferrer"` |

Browse link sources (checked 2026-12-10): Phantom `https://phantom.com/ul/browse/<url>?ref=<ref>` ([docs](https://docs.phantom.com/phantom-deeplinks/other-methods/browse)); Solflare `https://solflare.com/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse)); Backpack `https://backpack.app/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.backpack.app/deeplinks/other-methods/browse)). `ref` is the site origin. Jupiter documents only a desktop extension and Jupiter Mobile QR login via WalletConnect, with no browse link, so Jupiter gets an install link only. Trust Wallet's developer docs could not be fetched, so its browse link format is unconfirmed and Trust gets an install link only. The links are built from `window.location` in the browser, never from user input, and only for https origins.

Limits and decisions:
- The wallet in-app browser is a separate browser context. Cookies and the Supabase session from Chrome are not shared, so the user may need to log in again there. The UI says so. Wallet login (SIWS) works there once the wallet is linked.
- The SIWS challenge stays bound to `SIWS_DOMAIN` and `SIWS_URI`. The deep link keeps the same origin, so the domain the wallet signs is unchanged.
- Solana Mobile Wallet Adapter is not used. It targets native Android apps (and Android Chrome via an Android intent in some adapters) and adds a second signing path. Not evaluated on a device, so no claim is made either way.
- Phantom, Solflare and Backpack documented that `browse` links are meant to be clicked by a user or handled by an app, not pasted into the browser. Paydeck renders them as ordinary links the user taps.
- The CSP (`src/lib/security/csp.ts`) has no `navigate-to` directive, and plain anchor navigation is not blocked by it. Wallet icons are `data:` URIs, which `img-src` allows.
- Whether each wallet's in-app browser registers via Wallet Standard (versus only a legacy injected provider) is unconfirmed. If a wallet does not register, the page will still show the picker inside the in-app browser.

Reading the table: for any wallet, the runtime check is what decides. If a wallet advertises `solana:signAndSendTransaction` Paydeck offers the refund button for it. If it advertises only `solana:signTransaction`, the button is disabled and the panel explains why. Mobile in-app browser links are described in the section below and are untested on device.

Owner action: run each wallet through connect, message sign, pay, and refund (full and partial) on Mainnet with small amounts, then record the result and wallet version in HANDOFF.md. Until then no wallet may be described as verified.

## Wallet replacement

Two separate flows exist. Neither one costs a fee or touches funds. All challenge checks run on the server.

### A. Normal replacement (two signatures)

Needs a session with verified email, a sign in within the last 15 minutes, a signature from the CURRENT linked wallet and a separate signature from the NEW wallet.
- `POST /api/wallet/challenge` with purpose `wallet-replace-old` is issued only for the address currently linked to the account (read from the database). Purpose `wallet-replace-new` is issued for an address that is not the current one and not linked to any account.
- Each challenge is bound to the account, one wallet address, the purpose, the domain and URI (`SIWS_DOMAIN`, `SIWS_URI`), expires after 300 seconds, carries a random nonce stored only as a keyed hash and is single use.
- `POST /api/wallet/replace` takes `{ newWalletAddress, old: {challengeId, nonce, signature}, new: {...}, walletName? }`. The server rebuilds both messages and verifies both Ed25519 signatures (`replaceWalletTwoSignature` in `src/server/services/wallet-change.ts`), then `replace_wallet` locks both challenges, checks account, address, purpose and expiry again, consumes both and swaps the address in one transaction. Any failure spends nothing.
- The previous single signature `wallet-link` purpose is no longer accepted for challenges. `replace_wallet` has a new signature (migration `20261223000000`).
- Replayed, expired, cross account, wrong purpose and wrong address challenges are rejected. A client supplied address is never trusted without the matching signature.

### B. Lost wallet recovery (48 hour cooldown)

For a user who can no longer sign with the current wallet. Steps:
1. Sign in to the existing account and 2. sign in fresh (within 15 minutes).
3. Prove access to the REGISTERED email. `POST /api/wallet/recovery/email-code` asks Supabase Auth to send a one time code to the email on the signed in account (the address is never taken from the request, so nothing is revealed about other emails). `POST /api/wallet/recovery/email-verify` checks the code and records a 15 minute, single use proof (`wallet_recovery_email_checks`). The code email uses the Supabase project's SMTP and its template must include the `{{ .Token }}` code.
4. and 5. Connect the proposed wallet and sign a `wallet-recovery` challenge with it.
6. `POST /api/wallet/recovery/request` creates a PENDING `wallet_recovery_requests` row. The wallet does not change.
7. A security email to the registered email is sent (see Email delivery below).
8. The 48 hour cooldown starts (`completes_at = requested_at + 48 hours`, enforced by a check constraint).
9. `POST /api/wallet/recovery/cancel` cancels at any time while pending.
10. `POST /api/wallet/recovery/complete` (the owner) or the scheduled `GET|POST /api/internal/wallet-recovery/complete` (daily cron, same bearer secret as reconcile) completes only after 48 hours. `complete_wallet_recovery` re-checks status, cooldown, merchant review, that the linked wallet is still the one recorded at request time and that the new address is still free, and the service re-verifies the stored ownership signature. It then swaps the wallet, marks the request completed, deletes the account's `auth.sessions` (all sessions are signed out) and writes audit rows, in one transaction.

Safeguards:
- One pending request per account (partial unique index plus a wallet row lock).
- Nothing activates on request. No admin function sets a wallet. Admins can only approve or reject a merchant request, and an approval does not shorten the cooldown. Admins cannot review their own account.
- Audit events: `wallet_recovery_requested`, `wallet_recovery_cancelled`, `wallet_recovery_review_approved` or `_rejected` (admin), `wallet_recovery_approved`, `wallet_recovery_completed`, `wallet_recovery_rejected`.
- Merchant accounts need an admin decision (`admin_users`, `review_wallet_recovery`, route `POST /api/admin/wallet-recovery/[id]/decision`, queue `GET /api/admin/wallet-recovery`). The explanation (10 to 2000 characters) and 1 to 10 evidence references are mandatory and stored in the append only `wallet_recovery_decisions`. There is no admin page for this yet, only the API.
- No private keys or seed phrases are stored. The request stores the public ownership message and the signature of the new wallet.
- The username, profile, history and merchant identity are never modified. Payments, refunds and in flight payment attempts keep their recipient snapshot and settle to the wallet they were created for. Existing invoices and payment requests have no recipient snapshot. They resolve the merchant wallet when a payer starts a payment, so an unpaid invoice with no payment started yet is paid to the new wallet after replacement. Historical records keep the original addresses, and `audit_events` keeps the old and new address.
- Wallet addresses stay unique across accounts (`wallets.address` unique constraint, re-checked at request and completion).

### Email delivery for recovery notices
Paydeck has no email service of its own beyond Supabase Auth. Security notifications use SMTP through `SMTP_HOST`, `SMTP_PORT` (default 465), `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` (server environment, never client). When any of them is missing the notice status is `not_configured`, the API response and the settings page say that no email was sent, and nothing claims delivery. `sent` means the SMTP server accepted the message. Delivery in production requires the owner to set these variables (for example a Gmail app password) and is not tested here. The status is stored on the request (`request_notification`, `completion_notification`).

Existing limitations: payments already started to the old wallet settle to the old wallet. A merchant must still hold the old wallet to refund older payments. Verified on PGlite only. No live wallet signature, SMTP or Supabase Auth code was tested.

## Email delivery

Configure Supabase custom SMTP with Gmail credentials stored in provider settings/secrets. Verify signup and password-reset flows. Gmail account sending limits are a constraint. SMTP credentials must never appear in client bundles, logs, repository files, or `.env.example` values.

### Effect on invoices, requests and payments
An invoice or payment request records its settlement wallet when it becomes payable and keeps it. After a replacement or recovery, pending invoices and requests still pay the original wallet and verification compares chain data with that recipient. New invoices, new requests and username payments resolve to the new verified wallet. Payments already started keep their recipient. The recipient of a pending document cannot be edited by users, admins or the service role.

## Reconciliation and wallet changes
A wallet replacement or recovery never changes the recipient of a payment that already started, so the scheduled reconcile sweep (GitHub Actions every five minutes, Vercel daily) verifies against the stored recipient snapshot. The daily Vercel cron `30 4 * * *` completes recovery requests whose 48 hour cooldown has passed. Recovery notices need the SMTP configuration described in SUPABASE_RUNBOOK.md. SMTP delivery and the Supabase OTP email were never tested against a real mail account.
