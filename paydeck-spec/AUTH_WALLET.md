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

Mobile return to browser (deeplink) status per wallet is in the table under "Return to browser flow (mobile)". It is implemented, untested on device, and does not change the Tested column above.

## Supported wallet set and mobile connection

Status: **implemented, untested on device.** No real wallet, phone or browser extension exists in the build environment. Nothing below is verified.

Approved wallets: Phantom (mandatory), Solflare (mandatory), Jupiter Wallet, Backpack, Trust Wallet. The catalog is `src/features/wallet/supported-wallets.ts`. `listWallets`, `listPayingWallets` and `listRefundWallets` in `src/features/wallet/wallet-standard.ts` keep only wallets whose registered Wallet Standard `name` exactly equals a catalog name (case sensitive, no substring match), after the existing feature checks. MetaMask, OKX Wallet and any other wallet are never listed. Registered names `Phantom`, `Solflare` and `Backpack` are the vendors' product names. `Trust` / `Trust Wallet` and `Jupiter` / `Jupiter Wallet` are accepted because the exact registered string was not confirmed from the docs fetched on 2026-12-10, so both likely forms are allowed. Confirm each name on a real install and tighten the list.

Mobile approach (browse links, fallback): Chrome on Android has no injected Wallet Standard wallets, so nothing is detected there. The shared component `src/features/wallet/wallet-picker.tsx` replaces the old dead-end notice in signup, login, replace wallet, recover wallet, checkout and refunds. For each approved wallet that was not detected it shows:

| Context | Action |
|---|---|
| Mobile user agent, wallet not detected, and wallet has deeplink metadata (Phantom, Solflare, Backpack) | Primary button "Connect with <Wallet> app" starts the return to browser flow (next section). "Open <Site> inside <Wallet> app instead" stays as a secondary link |
| Mobile user agent and wallet has a documented browse link | "Open in <Wallet> app": opens the current page (origin, path and query, URL-encoded, no hash) inside the wallet in-app browser, where the wallet injects its Wallet Standard provider |
| Otherwise | "Get <Wallet>": install page, opens in a new tab with `rel="noopener noreferrer"` |

Browse link sources (checked 2026-12-10): Phantom `https://phantom.com/ul/browse/<url>?ref=<ref>` ([docs](https://docs.phantom.com/phantom-deeplinks/other-methods/browse)); Solflare `https://solflare.com/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse)); Backpack `https://backpack.app/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.backpack.app/deeplinks/other-methods/browse)). `ref` is the site origin. Jupiter documents only a desktop extension and Jupiter Mobile QR login via WalletConnect, with no browse link, so Jupiter gets an install link only. Trust Wallet's developer docs could not be fetched, so its browse link format is unconfirmed and Trust gets an install link only. The links are built from `window.location` in the browser, never from user input, and only for https origins.

Limits and decisions:
- The wallet in-app browser is a separate browser context. Cookies and the Supabase session from Chrome are not shared, so the user may need to log in again there. The UI says so. Wallet login (SIWS) works there once the wallet is linked.
- The SIWS challenge stays bound to `SIWS_DOMAIN` and `SIWS_URI`. The deep link keeps the same origin, so the domain the wallet signs is unchanged.
- Solana Mobile Wallet Adapter (MWA) was evaluated on 2026-12-10 from its documentation and is **not adopted now**. See "Mobile Wallet Adapter evaluation" below.
- Phantom, Solflare and Backpack documented that `browse` links are meant to be clicked by a user or handled by an app, not pasted into the browser. Paydeck renders them as ordinary links the user taps.
- The CSP (`src/lib/security/csp.ts`) has no `navigate-to` directive, and plain anchor navigation is not blocked by it. Wallet icons are `data:` URIs, which `img-src` allows.
- Whether each wallet's in-app browser registers via Wallet Standard (versus only a legacy injected provider) is unconfirmed. If a wallet does not register, the page will still show the picker inside the in-app browser.

Reading the table: for any wallet, the runtime check is what decides. If a wallet advertises `solana:signAndSendTransaction` Paydeck offers the refund button for it. If it advertises only `solana:signTransaction`, the button is disabled and the panel explains why. Mobile in-app browser links are described in the section below and are untested on device.

Owner action: run each wallet through connect, message sign, pay, and refund (full and partial) on Mainnet with small amounts, then record the result and wallet version in HANDOFF.md. Until then no wallet may be described as verified.

## Return to browser flow (mobile)

Status: **implemented, untested on device.** No real wallet, phone or mobile browser was available. Nothing here is a compatibility claim. Each step follows the vendor documentation only.

Goal: a mobile user connects in a wallet app, and the wallet sends them back to the same browser (Android Chrome or another browser, iOS Safari) with the wallet already connected, instead of continuing inside the wallet in-app browser.

### Protocol summary
Phantom, Solflare and Backpack publish the same encrypted deeplink protocol. Universal link bases: `https://phantom.com/ul/v1/<method>`, `https://solflare.com/ul/v1/<method>`, `https://backpack.app/ul/v1/<method>`. Code: `src/features/wallet/deeplink/` (`protocol.ts`, `flow-store.ts`, `redirect.ts`, `return-handler.ts`, `start-flow.ts`, `payment-flows.ts`, `picker-actions.ts`, `use-deeplink-return.ts`) and the return route `src/app/wallet/return/page.tsx`.
1. `connect`: the browser creates a new x25519 keypair (tweetnacl) and opens `<base>/connect` with `app_url` (the page origin), `dapp_encryption_public_key`, `redirect_link` and `cluster=mainnet-beta`. `redirect_link` is `<origin>/wallet/return?pd_flow=<opaque id>` and must be https on the page origin (http only for localhost outside production).
2. The wallet redirects to `redirect_link` with the wallet encryption public key, a 24 byte `nonce` and `data` (nacl.box ciphertext of `{public_key, session}`). Errors come back as `errorCode` and `errorMessage`.
3. The page derives the shared secret and decrypts. The connected address comes from the decrypted data. It is unauthenticated until the SIWS signature (or the server payer and refund signer checks) confirms it, because the wallet key that decrypts it arrives in the same URL.
4. `signMessage` (login, link, replace, recover): after a real user tap on "Continue in <Wallet> to sign", the page opens `<base>/signMessage` with an encrypted payload `{message, session, display: utf8}`. The response carries the detached signature, which is also verified locally before the server call.
5. `signTransaction` (pay): payload `{transaction, session}` with the base58 serialized transaction. The wallet returns the signed transaction. Paydeck posts it to the same execute endpoint as the Wallet Standard path.
6. `signAndSendTransaction` (refund): payload `{transaction, session}`. The wallet returns the signature. Paydeck posts it to the same refund verify endpoint.
The server endpoints (`/api/wallet/challenge`, `/api/wallet/verify`, `/api/wallet/replace`, `/api/wallet/recovery/*`, the order, execute and refund routes) are unchanged. The challenge is still bound to `SIWS_DOMAIN` and `SIWS_URI`, single use and short lived, and the server verifies the signature. Payments and refunds keep independent on chain verification.

### Per wallet
| Wallet | Return to browser | Notes |
|---|---|---|
| Phantom | Implemented, untested on device (connect, sign in, link, replace, recover, pay). Refund is not offered | Phantom documents `signAndSendTransaction` as deprecated and Paydeck refunds need send and sign, so Phantom refunds are unsupported through the deeplink. The UI says nothing was sent and keeps the open in app link. Phantom 26.43.1 and later does not redirect at all if the redirect origin fails validation, so the user can be left in the wallet app (see no callback below) |
| Solflare | Implemented, untested on device (all flows including refund) | Documents `signAndSendTransaction` |
| Backpack | Implemented, untested on device (all flows including refund) | The connect page lists the wallet key response parameter as `wallet_xxx` while its Encryption page says `wallet_encryption_public_key`. Only `wallet_encryption_public_key` is accepted. If a real device returns another name, connect will fail with an invalid response and the parameter name in the catalog must be changed |
| Jupiter Wallet | **No return to browser path** | Jupiter docs ([Jupiter Mobile adapter](https://developers.jup.ag/docs/tool-kits/wallet-kit/jupiter-mobile-adapter.md), [wallet extension](https://developers.jup.ag/docs/tool-kits/wallet-kit/jupiter-wallet-extension.md)) show only a desktop extension and Jupiter Mobile QR login through WalletConnect (Reown). No same device deeplink connect or sign protocol with a redirect is documented, so none is built. Only the install link is offered, and the UI says it cannot return you to your browser |
| Trust Wallet | **No return to browser path** | The developer docs ([developer.trustwallet.com](https://developer.trustwallet.com/)) could not be fetched in text form (the site returned a marketing page), so nothing documented was found. No Solana dapp deeplink with redirect was assumed. Only the install link is offered, and the UI says it cannot return you to your browser. This is a gap in research, not proof that no such path exists |

### No callback and unfinished flows
If a wallet does not redirect (for example the Phantom validation case) the user stays in the wallet app. The picker shows "If you stay in the wallet app, switch back to your browser and tap Try again." When the page is opened with an unfinished, unexpired flow the return page shows "Waiting for wallet" with Cancel, which clears the record.

### Security model
- A new ephemeral x25519 keypair is created per flow. The wallet binds the shared secret to the dapp public key, so the same keypair is reused across the connect and sign steps of one flow, and each step is stored under a new flow id (`rotateStep`).
- The secret key is stored only in `localStorage` under `pd_deeplink_flow:<id>` with a 10 minute TTL (`FLOW_TTL_MS`). It is never placed in a URL, sent to the server or logged, and the record is deleted when the flow is taken or rotated. It holds the dapp secret key, the wallet encryption key and the wallet session token, which together let a script on this origin decrypt wallet responses and build requests the wallet would still ask the user to approve. Records that are never used are removed when they are purged: on the next flow start, on every load of the return page, on Cancel and on log out (the Log out button clears all flow records and the replace proof).
- Single use: `take()` reads and deletes the record, so a replayed return URL finds nothing. An unknown or expired `pd_flow` does nothing.
- URL stripping: the return page calls `history.replaceState` before any await, so `data`, `nonce`, the wallet key and `pd_flow` do not stay in history. Referrer-Policy stays `strict-origin-when-cross-origin`, so even before stripping a cross origin request sends only the origin.
- Only the opaque flow id travels in `redirect_link`. The stored origin must equal `window.location.origin`. The post flow destination must be a relative path starting with `/` and not `//`.
- No server side storage of flow state. Reason: the key must never leave the browser, and a server record would add a custody-like secret store and a new trust surface for no gain, since the same browser reads the state back. Cost: the flow only completes in the same browser profile, and clearing site data mid flow cancels it.
- Address and challenge binding: the challenge is requested for the connected address, and the returned signature must verify locally against that address and the challenge message. The server then verifies the signature as before. The local check is an extra, not a replacement. Pay and refund rely on the server checks (payer equals the connected address, `assertRefundSigner`), not on a client comparison.
- Network failures on the return page (offline, dropped connection) show an error with a link back instead of staying on the checking view. After a payment is submitted, a failed status check says the result could not be checked and points to the payment page.
- Replace wallet: the first (old wallet) signature is held in `localStorage` key `pd_replace_old_proof` for at most 10 minutes, single use, and cleared on success, failure, Cancel, log out and expiry purge (return page load). The stash also records the signed in user (`ownerId`); a stash for another user or for nobody is discarded when read. It is a signature over a public challenge, not a secret key, and the server still requires both signatures, the fresh login rule and its own checks.
- Recover wallet relies on the server side email proof tied to the Supabase session cookie, which the same browser keeps.

### localStorage versus sessionStorage
`localStorage` is used because Android can open the redirect in a new tab, and `sessionStorage` is per tab, so the flow would not be found. Trade-off: the record is readable by any script on the origin until it expires or is used. Mitigations: a 10 minute TTL, single use, purge of expired records (flow start, return page load, Cancel, log out), the CSP in `src/lib/security/csp.ts`, and the fact that the keypair only protects one wallet response.

### Payment and refund specifics
- Pay: after connect, the order is created with `payerWallet` equal to the connected address (guests), or the server payer must equal the connected address. The transaction is converted base64 to base58 for the deeplink and back for execute. The execute call and on chain verification are unchanged.
- URL length: `MAX_DEEPLINK_URL_LENGTH = 4096` in `src/features/wallet/deeplink/payment-flows.ts`. This is an **unverified assumption**. No wallet documents a limit, and 2048 would block most swap transactions. Above the limit the flow is dropped and the user gets the open in app message. The order has already been created on the server but nothing is signed or sent.
- Refund: `/api/refunds` is called after connect on the deeplink path (the Wallet Standard path calls it before connect). `assertRefundSigner` runs before the deeplink is built. If the signer mismatches, a created but unsent refund record remains, as in the existing path. The server verifies the finalized transfer independently. There is no client broadcast and no server relay.

### Mobile Wallet Adapter evaluation (checked 2026-12-10)
Sources: [web apps](https://docs.solanamobile.com/get-started/web/apps.md), [installation](https://docs.solanamobile.com/get-started/web/installation.md), [UX guidelines](https://docs.solanamobile.com/get-started/web/ux-guidelines.md), [Local Network Access](https://docs.solanamobile.com/recipes/mobile-wallet-adapter/local-network-access.md).
- Web integration is `registerMwa()` from `@solana-mobile/wallet-standard-mobile`. It works from Android Chrome and Chrome PWAs only. Other Android browsers (Firefox, Opera, Brave) and all iOS browsers are not supported.
- Documented wallets: Seed Vault Wallet, Solflare, Phantom. Backpack, Jupiter Wallet and Trust Wallet are not listed.
- It uses Android intents and a local WebSocket, needs the browser Local Network Access permission prompt (library 0.5.0 or later), and connect plus signMessage must happen in one user gesture (use signIn) or Chrome blocks the intent.
- Decision: not adopted now. The user wants any Android browser to work, MWA covers only 2 of the 5 wallets, it adds a dependency and a second signing path, and the deeplink flow already covers Phantom, Solflare and Backpack in any browser. It remains a valid Android Chrome only enhancement for Phantom and Solflare. Revisit after the on device tests in HANDOFF.md.

### Sources for the deeplink protocol (checked 2026-12-10)
[Phantom connect](https://docs.phantom.com/phantom-deeplinks/provider-methods/connect.md), [Solflare connect](https://docs.solflare.com/solflare/technical/deeplinks/provider-methods/connect.md), [Backpack connect](https://docs.backpack.app/deeplinks/provider-methods/connect.md). The same sites document signMessage, signTransaction and signAndSendTransaction.

## Wallet replacement

Two separate flows exist. Neither one costs a fee or touches funds. All challenge checks run on the server.

### A. Normal replacement (two signatures)

Entry point for A and B: the single "Change wallet" button under the linked wallet on Settings. Its dialog asks "Do you still have your current wallet?": "Yes, I have it" opens A, "No, I lost it" opens B. The flows, endpoints, signatures, waits and the return path `/app/settings` are unchanged; only where they appear moved. A pending recovery shows its status with Cancel in the same row. An embedded wallet skips the question and opens A.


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
- The username, profile, history and merchant identity are never modified. Payments, refunds and in flight payment attempts keep their recipient snapshot and settle to the wallet they were created for. Invoices record a recipient snapshot (see below), so an unpaid invoice that was already published keeps paying the wallet it was published with. Historical records keep the original addresses, and `audit_events` keeps the old and new address.
- Wallet addresses stay unique across accounts (`wallets.address` unique constraint, re-checked at request and completion).

### Email delivery for recovery notices
Paydeck has no email service of its own beyond Supabase Auth. Security notifications use SMTP through `SMTP_HOST`, `SMTP_PORT` (default 465), `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` (server environment, never client). When any of them is missing the notice status is `not_configured`, the API response and the settings page say that no email was sent, and nothing claims delivery. `sent` means the SMTP server accepted the message. Delivery in production requires the owner to set these variables (for example a Gmail app password) and is not tested here. The status is stored on the request (`request_notification`, `completion_notification`).

Existing limitations: payments already started to the old wallet settle to the old wallet. A merchant must still hold the old wallet to refund older payments. Verified on PGlite only. No live wallet signature, SMTP or Supabase Auth code was tested.

## Email delivery

Configure Supabase custom SMTP with Gmail credentials stored in provider settings/secrets. Verify signup and password-reset flows. Gmail account sending limits are a constraint. SMTP credentials must never appear in client bundles, logs, repository files, or `.env.example` values.

### Effect on invoices and payments
An invoice records its settlement wallet when it becomes payable and keeps it. After a replacement or recovery, pending invoices still pay the original wallet and verification compares chain data with that recipient. New invoices and username payments resolve to the new verified wallet. Payments already started keep their recipient. The recipient of a pending document cannot be edited by users, admins or the service role.

## Reconciliation and wallet changes
A wallet replacement or recovery never changes the recipient of a payment that already started, so the scheduled reconcile sweep (GitHub Actions every five minutes, Vercel daily) verifies against the stored recipient snapshot. The daily Vercel cron `30 4 * * *` completes recovery requests whose 48 hour cooldown has passed. Recovery notices need the SMTP configuration described in SUPABASE_RUNBOOK.md. SMTP delivery and the Supabase OTP email were never tested against a real mail account.

## Return destinations and guest boundary (checkpoint 2)
- One validator, `src/lib/auth/return-to.ts`, is used by `src/proxy.ts`, `/login`, `/signup`, `LoginForm`, onboarding, `/auth/callback`, `/auth/confirm` and `requireAccount`. The proxy forwards the validated destination in an `x-return-to` request header for server components.
- Allowed: `/app`, `/app/<up to 4 plain segments>`, `/app/pay` with `to=<plain value>`, `/i/<inv_ref>`, `/u/<username>`, `/receipt/<pay_ref>`. Rejected: absolute and protocol-relative URLs, backslashes, control characters and whitespace, `#` fragments, any `%` in the path, `..` segments, `/login`, `/signup`, `/api`, `/admin`, unknown routes, paths over 512 characters. Query keys outside the allowlist are dropped; values must match `[A-Za-z0-9_.-]{1,64}`.
- Email confirmation: `emailRedirectTo` is `/auth/confirm?next=<destination>` and the Confirm signup template appends `token_hash` and `type=email`; for `signup` and `email` types `/auth/confirm` verifies the hash on a cookie free client (any device), revokes the session that call created and redirects to `/auth/verified` ("Email verified", "Go back to Paydeck and tap I've verified.", small "Continue here" link to `/login`). It never signs the opening browser in and never continues onboarding there. A token that fails (already used, expired, unknown) redirects to `/auth/verified?result=used` ("This link was already used. If you've verified, go back to Paydeck and tap I've verified, or log in."). A used token cannot be told from an unknown one, so the page never claims the email is verified and says nothing about any account. `recovery` and other types are unchanged.
- "I've verified": the sign up form keeps the password in component memory only. The button calls `signInWithPassword` with it; Supabase answers "Email not confirmed" until the link was opened (message "Not verified yet. Open the link in your email first."). On success the server page recomputes the stage from the new session (`<Onboarding key={stage}>`), so the account opens at the Choose a username step or wherever it stopped. The email (never the password) is kept in `sessionStorage` so a reload returns to the verify step; with no password in memory the card shows email and password fields and "Continue" instead of the button.
- Resume on login: every successful login (email, username, wallet) navigates to `/signup?next=<destination>`, which opens the step the account stopped at (verify email, username, account type, connect wallet) or forwards to the destination when complete. `/login` does the same for an already signed in visitor. `requireAccount` (all `/app` pages) sends an unfinished account to `/signup?next=<path>`.
- A guest wallet is never linked, stored or used for login. Linking a wallet needs the normal verification flow while signed in.

## Payment execute credentials
`POST /api/payments/execute` needs a session or the guest proof, which is the `guestWallet` body field. With neither it returns `401` before any lookup. With credentials that do not match the payment it returns the uniform `404`.

## Openfort embedded wallets (2027-01-11)
- **Login:** no second login. `OpenfortProvider` gets `thirdPartyAuth = { provider: SUPABASE, getAccessToken }`. `getAccessToken` returns the current Supabase session `access_token` (read through `auth.getSession()` of the `@supabase/ssr` browser client) or null. Openfort `signOut` runs when the Supabase session ends and from the Log out button. `connectOnLogin` is false, so a wallet exists only after Create a wallet.
- **Chain and cluster:** Solana (SVM). The cluster comes from `NEXT_PUBLIC_SOLANA_NETWORK` (devnet only for the exact value `devnet`, otherwise mainnet-beta).
- **Recovery:** passkey by default (`RecoveryMethod.PASSKEY`). Password recovery is the fallback. It is used automatically only when the browser reports no PRF support (`PublicKeyCredential` missing, or `getClientCapabilities` says `extension:prf` false) or Openfort returns a PRF not supported error. Any other passkey failure shows the error and offers a button for a password, never automatically. Password minimum is 12 characters. Automatic recovery is not used because its root of trust is the auth token that Paydeck's server controls. The 48 hour Paydeck recovery stays for external wallets only.
- **Binding:** `POST /api/wallet/embedded/link` with a SIWS signature (see API_CONTRACTS). One wallet per account, uniqueness unchanged.
- **Replacement:** the existing flow, with `newWalletKind`. Funds must be moved out first. Replacement is not gated by the passkey check.
- **Passkey check at Send:** optional, embedded wallets only, off by default. It is separate from Openfort's recovery passkey. See SECURITY.md and D-40.
- Not verified with a real Openfort project (see TESTING.md).
- **Export key:** Reveal step. Key is not requested until Reveal, is removed on Hide, tab switch, unmount and after 30 seconds, and a fresh Paydeck passkey confirmation (`POST /api/passkey/confirm`) runs first when the check is on. Openfort's own Export key screen was evaluated and not used (D-42).
- **Passkey check reset:** lost passkey, email code to the registered email, request, 48 hour wait, completion turns the check off. Needs a fresh sign in. Cancel any time. Completed by the daily recovery sweep or on the next Settings read. See SECURITY.md and D-43.

## Send opens the linked wallet app (fix-send-direct-wallet)
- Device memory: `pd_last_wallet` in `localStorage` holds `{ walletId, address, accountId | null }`. Non secret, no expiry because it grants nothing: the wallet still approves every payment and the signer address must equal the verified wallet. A record matches only the same verified address and, when it has one, the same account id. It is saved after wallet sign in, link, replace and a verified deeplink sign in or payment, never for a guest.
- Server fallback: `wallets.wallet_standard_name` (set at link or replace) is passed to checkout and used when the device has no record. The device record wins.
- Decision (`chooseSendRoute`): injected wallet first. Else on a phone, a remembered wallet with a deeplink flow (Phantom, Solflare, Backpack) starts that wallet's connect then sign flow from the Send tap. Else the wallet picker. Jupiter Wallet and Trust Wallet have no documented deeplink flow and always get the picker. A failed direct start shows an error and a "Use a different wallet" link.
- Sessions: not reused. The deeplink session token only works with the dapp keypair that made the connect, and that secret key stays in the 10 minute single use flow record. Its TTL, the single use flow id and the rotation per step are unchanged. Each Send therefore runs connect then sign with a new keypair.
- Not tested on a real phone or wallet.

## Wallet signing compatibility matrix (D-46, 2027-01-15)

Sources are in WALLET_SIGNING_AUDIT.md. "Live tested" means a person ran it on a real wallet. Only one cell is live confirmed: Phantom, Send as is with SOL, with Lighthouse, confirmed by the user. Phantom Convert after D-45 is not live tested. Every other row is untested. "Docs silent" means the vendor documents nothing, so Paydeck cannot promise anything about that behavior. It handles what is documented and refuses the rest safely. A refusal sends nothing and says nothing was charged, but it can still block a payment. Wallets can change behavior without notice.

Paydeck accepts these wallet changes on payments: read-only Lighthouse instructions, and ComputeBudget limit and price within caps (limit at most 1,400,000 units, limit times price at most 5,000,000 lamports). It refuses a replaced blockhash, any other program, edits, reordering and version changes. Platform names: extension (desktop browser), in-app (wallet app browser on Android or iOS), deeplink (browser to wallet app and back), embedded (Paydeck wallet).

| Wallet | Platform | Flow | Documented behavior | Paydeck handling | Live tested |
|---|---|---|---|---|---|
| Phantom | Extension | Pay and Send as is (transfer) | May add Lighthouse assertions and priority fee instructions to unsigned dapp transactions, on all platforms (docs list extension, in-app, deeplinks) | Accepts read-only Lighthouse and ComputeBudget within caps (D-44, D-46). Anything else refused, nothing sent | Yes, extension or app: Send as is SOL with Lighthouse, user confirmed. Other cells No |
| Phantom | Extension | Convert (swap) | Same as above. Docs silent on lookup table swaps | Accepts Lighthouse (D-45) and ComputeBudget within caps. JupiterZ refuses any change and re-routes | No (Convert after D-45 not live tested) |
| Phantom | Extension | Message signing (SIWS, link, replace, recovery) | Parses SIWS text and rejects a domain that is not the page host (error -32000, no prompt). Off-chain header: docs silent | Exact text or off-chain header wrapped exact text accepted (D-46). SIWS_DOMAIN must equal page host | No |
| Phantom | In-app browser | Pay and Send as is (transfer) | May add Lighthouse assertions and priority fee instructions to unsigned dapp transactions, on all platforms (docs list extension, in-app, deeplinks) | Accepts read-only Lighthouse and ComputeBudget within caps (D-44, D-46). Anything else refused, nothing sent | Yes, extension or app: Send as is SOL with Lighthouse, user confirmed. Other cells No |
| Phantom | In-app browser | Convert (swap) | Same as above. Docs silent on lookup table swaps | Accepts Lighthouse (D-45) and ComputeBudget within caps. JupiterZ refuses any change and re-routes | No (Convert after D-45 not live tested) |
| Phantom | In-app browser | Message signing (SIWS, link, replace, recovery) | Parses SIWS text and rejects a domain that is not the page host (error -32000, no prompt). Off-chain header: docs silent | Exact text or off-chain header wrapped exact text accepted (D-46). SIWS_DOMAIN must equal page host | No |
| Phantom | Deeplink | Pay and Send as is (transfer) | May add Lighthouse assertions and priority fee instructions to unsigned dapp transactions, on all platforms (docs list extension, in-app, deeplinks) | Accepts read-only Lighthouse and ComputeBudget within caps (D-44, D-46). Anything else refused, nothing sent | No |
| Phantom | Deeplink | Convert (swap) | Same as above. Docs silent on lookup table swaps | Accepts Lighthouse (D-45) and ComputeBudget within caps. JupiterZ refuses any change and re-routes | No (Convert after D-45 not live tested) |
| Phantom | Deeplink | Message signing (SIWS, link, replace, recovery) | Parses SIWS text and rejects a domain that is not the page host (error -32000, no prompt). Off-chain header: docs silent | Exact text or off-chain header wrapped exact text accepted (D-46). SIWS_DOMAIN must equal page host | No |
| Phantom | Extension, in-app | Refund | Wallet standard `solana:signAndSendTransaction` recommended | Chain verification, extra instructions ignored, different blockhash goes to review | No |
| Phantom | Deeplink | Refund | `signAndSendTransaction` deeplink deprecated | Unsupported, explained to the user | No |
| Solflare | Extension | Pay, Send as is, Convert | Docs describe signTransaction, signAndSendTransaction and signMessage. Docs silent on added instructions, fees, blockhash or version | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Solflare | Extension | Message signing | Docs describe signTransaction, signAndSendTransaction and signMessage. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Solflare | In-app browser | Pay, Send as is, Convert | Docs describe signTransaction, signAndSendTransaction and signMessage. Docs silent on added instructions, fees, blockhash or version | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Solflare | In-app browser | Message signing | Docs describe signTransaction, signAndSendTransaction and signMessage. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Solflare | Deeplink | Pay, Send as is, Convert | Docs describe signTransaction, signAndSendTransaction and signMessage. Docs silent on added instructions, fees, blockhash or version | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Solflare | Deeplink | Message signing | Docs describe signTransaction, signAndSendTransaction and signMessage. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Solflare | Extension, in-app, deeplink | Refund | signAndSendTransaction documented (deeplink) | Chain verification, different blockhash goes to review | No |
| Backpack | Extension | Pay, Send as is, Convert | Deeplink docs only. Extension and in-app behavior docs silent. Added instructions, fees, blockhash, version docs silent | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Backpack | Extension | Message signing | Deeplink docs only. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Backpack | In-app browser | Pay, Send as is, Convert | Deeplink docs only. Extension and in-app behavior docs silent. Added instructions, fees, blockhash, version docs silent | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Backpack | In-app browser | Message signing | Deeplink docs only. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Backpack | Deeplink | Pay, Send as is, Convert | Deeplink docs only. Extension and in-app behavior docs silent. Added instructions, fees, blockhash, version docs silent | Exact bytes, or Lighthouse and ComputeBudget within caps if the wallet adds them. Any other change refused, nothing sent | No |
| Backpack | Deeplink | Message signing | Deeplink docs only. Off-chain header: docs silent | Exact text or off-chain wrapped exact text accepted | No |
| Backpack | Extension, in-app, deeplink | Refund | signAndSendTransaction documented (deeplink) | Chain verification, different blockhash goes to review | No |
| Jupiter Wallet | Extension | Pay, Send as is, Convert | Integration guide only (wallet adapter). Docs silent on modification | Exact bytes, or accepted additions within caps. Anything else refused | No |
| Jupiter Wallet | Extension | Message signing | Docs silent | Exact or off-chain wrapped exact text | No |
| Jupiter Wallet | Extension | Refund | Docs silent | Needs `solana:signAndSendTransaction`, otherwise explained | No |
| Jupiter Wallet | In-app browser | Pay, Send as is, Convert | Integration guide only (wallet adapter). Docs silent on modification | Exact bytes, or accepted additions within caps. Anything else refused | No |
| Jupiter Wallet | In-app browser | Message signing | Docs silent | Exact or off-chain wrapped exact text | No |
| Jupiter Wallet | In-app browser | Refund | Docs silent | Needs `solana:signAndSendTransaction`, otherwise explained | No |
| Jupiter Wallet | Deeplink | All flows | No Paydeck deeplink support | Not offered | n/a |
| Trust Wallet | Extension | Pay, Send as is, Convert | Docs unreachable (developer.trustwallet.com redirects off site, docs.trustwallet.com does not resolve). No claim made | Exact bytes, or accepted additions within caps. Anything else refused | No |
| Trust Wallet | Extension | Message signing | Docs unreachable | Exact or off-chain wrapped exact text | No |
| Trust Wallet | Extension | Refund | Docs unreachable | Needs `solana:signAndSendTransaction`, otherwise explained | No |
| Trust Wallet | In-app browser | Pay, Send as is, Convert | Docs unreachable (developer.trustwallet.com redirects off site, docs.trustwallet.com does not resolve). No claim made | Exact bytes, or accepted additions within caps. Anything else refused | No |
| Trust Wallet | In-app browser | Message signing | Docs unreachable | Exact or off-chain wrapped exact text | No |
| Trust Wallet | In-app browser | Refund | Docs unreachable | Needs `solana:signAndSendTransaction`, otherwise explained | No |
| Trust Wallet | Deeplink | All flows | No Paydeck deeplink support | Not offered | n/a |
| Paydeck wallet (Openfort) | Embedded | Pay, Send as is, Convert, Solana Pay | Sign only, Paydeck controls the signer, nothing added | Same comparison as external wallets, server submits | No |
| Paydeck wallet (Openfort) | Embedded | Message signing | Openfort `signMessage` | Exact text only | No |
| Paydeck wallet (Openfort) | Embedded | Refund | Sign only | Exact bytes of the server built refund | No |

## Wallet id sent with Jupiter orders (D-48)
- Convert to USDC, authenticated invoice swaps and the deeplink return flow send the catalog id of the wallet that will sign (injected Wallet Standard wallet, remembered wallet for deeplinks, or `embedded`). The server uses it only to request Phantom orders without the JupiterZ router. It is untrusted, never used for authentication or any check, and an unknown value is ignored. Guest checkout (USDC direct transfer) sends none. With several injected wallets and none remembered, none is sent.

Update (D-49): Review detects the signing wallet from already authorized accounts (no popup), the remembered wallet, then the server's linked wallet name. See DECISIONS.md D-49.

## Password reset and confirmation links across devices
The PKCE `code` flow needs a verifier stored in the requesting browser, so a reset email requested on a PC failed when opened on a phone. The Reset Password and Confirm signup templates now link to `/auth/confirm?token_hash=...&type=...`, which calls `verifyOtp` on the server and sets the session on the device that opens the link. `/reset-password/update` reads that session from cookies only. The Magic Link template keeps `{{ .Token }}` for the wallet recovery and passkey reset email codes. `/auth/callback` still handles code links already sent. See SUPABASE_RUNBOOK.md section 4.
