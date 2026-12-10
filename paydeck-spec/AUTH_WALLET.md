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

Reading the table: for any wallet, the runtime check is what decides. If a wallet advertises `solana:signAndSendTransaction` Paydeck offers the refund button for it. If it advertises only `solana:signTransaction`, the button is disabled and the panel explains why. Mobile wallets (Mobile Wallet Adapter or deeplinks) are not covered by this flow and are untested.

Owner action: run each wallet through connect, message sign, pay, and refund (full and partial) on Mainnet with small amounts, then record the result and wallet version in HANDOFF.md. Until then no wallet may be described as verified.

## Wallet replacement

Require:
- authenticated session,
- fresh proof of control of the current wallet where available,
- signed challenge from new wallet,
- uniqueness check,
- security notification,
- audit event.

Implemented (Phase 6, FEAT-006):
- Session and verified email are required for both the challenge and the verification.
- The challenge is issued only for an account that already has a wallet, for a new address that is not the current one and not linked to any account. It is bound to that account, expires after 300 seconds and is single use.
- The server rebuilds the SIWS message and checks domain, nonce, expiry, address and the Ed25519 signature, then calls `replace_wallet`, which consumes the challenge, swaps `wallets.address` and writes the `wallet_replaced` audit row in one transaction. The `wallets` row is the connected wallet and the settlement wallet, so both change together.
- Existing payments, refunds and invoice snapshots keep the old wallet addresses. Refunds are still signed by the wallet recorded on the original payment, so a merchant who replaced a wallet must still hold the old wallet to refund older payments.
- Not implemented: fresh proof of control of the old wallet (would block recovery of a lost wallet), and a security notification email (no SMTP configured yet). The audit row is the only record. No admin recovery path exists.
- Payments already started to the old wallet when the replacement happens keep their snapshot and settle to the old wallet.
- Verified on PGlite only. No live wallet signature was tested.

If old wallet is inaccessible, provide a documented support/recovery process. Do not invent an admin recovery mechanism that bypasses ownership checks.

## Email delivery

Configure Supabase custom SMTP with Gmail credentials stored in provider settings/secrets. Verify signup and password-reset flows. Gmail account sending limits are a constraint. SMTP credentials must never appear in client bundles, logs, repository files, or `.env.example` values.
