# Security and Threat Model

## Assets to protect

- User sessions and email identities.
- Wallet-to-account association.
- Username ownership and recipient resolution.
- Invoice ownership and settlement state.
- Payment signatures and transaction associations.
- Provider API keys and SMTP credentials.
- Merchant and payment history.
- Integrity of on-chain verification.

## Threats and mitigations

### Password reset follow-up (reset-password-protections)
After a reset, other sessions are signed out with `signOut({ scope: "others" })` (the current device stays signed in), and the account owner gets a "password was changed" email from `POST /api/account/password-changed`. The route sends only to the session user's email, ignores the request body, is same-origin, and is limited to 3 per hour per user. Both steps are best effort and never block the redirect. If SMTP is unset the route reports `not_configured`. Existing access tokens on other devices can stay valid until they expire (Supabase JWT lifetime), but refresh tokens are revoked.

### Client-side recipient substitution
**Threat:** malicious client changes the destination wallet.  
**Mitigation:** backend resolves username/invoice to verified wallet; ignore client-supplied destination; verify actual on-chain recipient.

### Fake payment success
**Threat:** client claims success or forges Jupiter response.  
**Mitigation:** independent RPC verification at finalized commitment; verify mint, recipient, amount, signature uniqueness, and invoice or request association. Payer side: the swap input is derived from the transaction (fee, ATA rent and instructions separated), capped at the Jupiter order's authorized amount, and unrelated debits or missing evidence send the payment to Requires Review. Amounts that decide Paid or Underpaid come only from finalized on-chain balances. `SOLANA_RPC_FALLBACK_URL` serves RPC reads only when the primary is unreachable, never CoinGecko or Jupiter data.

### Duplicate/replayed payment
**Threat:** replayed signature or repeated API request.  
**Mitigation:** unique signature constraint, idempotency keys, single-use challenges, invoice locking, state transition validation.

### Invoice race / double payment
**Threat:** two payers submit against one invoice.  
**Mitigation:** atomically reserve/consume invoice; recheck status before order; reconcile unexpected second transfer without misrepresenting settlement.

### SIWS replay or phishing
**Threat:** stolen/replayed signature or malicious domain.  
**Mitigation:** domain/URI binding, secure nonce, short expiry, single use, server verification, explicit wallet message.

### Username enumeration
**Threat:** attacker discovers account emails or usernames.  
**Mitigation:** generic login responses, rate limiting, server-side email resolution, no email exposure.

### RLS bypass / data leakage
**Threat:** users read or modify another user's records.  
**Mitigation:** RLS on all user tables, service-role only server-side, negative policy tests, narrow public projections.

### Token impersonation
**Threat:** lookalike token symbol/name or unsupported mint.  
**Mitigation:** canonical mint address, CoinGecko identity mapping, on-chain owner/extension inspection, route feasibility, no symbol-only trust.

### Market-data manipulation or staleness
**Threat:** stale or misleading data creates unsafe payment.  
**Mitigation:** CoinGecko freshness policy, amount-aware eligibility, liquidity/volume thresholds, fail closed on stale/unavailable data.

### Token-2022 extension risk
**Threat:** transfer fee/hook/confidential/non-transferable behavior breaks execution/accounting.  
**Mitigation:** enumerate extensions, explicit allowlist, reject unsupported/unrecognized extensions, test actual net output.

### Reconcile endpoint abuse and double settlement (Phase 6)
**Threat:** an attacker calls the sweep endpoint, forges a status, or two schedulers run at once.
**Mitigation:** `RECONCILE_SECRET` (at least 24 characters) is compared with `crypto.timingSafeEqual` on SHA-256 digests (`src/lib/security/bearer.ts`), so length and content do not leak through timing. Unauthorized calls get 403 before any work. The request body is never read, so client status is ignored. Work is bounded (25 per call). An atomic SQL claim with a lease means concurrent or duplicate runs cannot process the same payment twice, and `settle_payment` stays idempotent underneath. Retry state is in the database, there are no in-process timers. Unresolved payments end in Requires Review, never Paid. The external scheduler must hold the secret in its own secret store where one exists (see DEPLOYMENT.md for the cron-job.org caveat).

### Wallet replacement abuse (Phase 6)
**Threat:** an attacker with a stolen session, or a malicious client, redirects future settlement to their wallet, steals a wallet already linked elsewhere, or replays a signature.
**Mitigation:** the replacement needs a session and verified email, a fresh 300 second single use challenge bound to the account and new address, and a valid signature from the new wallet over a server rebuilt message (domain, nonce, expiry, address). Consumption, the wallet swap and the audit row happen in one SQL transaction (`replace_wallet`, service role only). Clients have no write grant on `wallets`, and a trigger blocks address changes outside the function even for service role. Addresses linked to any account are rejected. Historical payments, refunds and invoices keep their recipient snapshots. The session must also come from a sign in within the last 15 minutes (`isRecentSignIn`, checked by the challenge and verify routes, fails closed), which blocks a stale or stolen long lived session. **Residual risk:** no proof of control of the old wallet and no notification email, so a session hijacked within 15 minutes of sign in, or an attacker who has the credentials, can still redirect future payments. The audit row records the change. Add an email notification once SMTP is live and consider a cool-down for open invoices.

### Admin Review abuse (Phase 6, FEAT-007)
**Threat:** a merchant or other signed in user reaches the admin tools, an admin or a compromised admin session marks a payment Paid or rewrites history, or the dashboard leaks secrets.
**Mitigation:** admin authority comes only from the `admin_users` table (enabled row, checked server side with the id returned by Supabase Auth `getUser`). Client metadata, JWT `user_metadata`, `account_type` and merchant status are never read. `admin_users` and `payment_review_decisions` have RLS enabled and no grants for `anon` or `authenticated`. Every admin SQL function is service role only and checks the admin id again. Non admins get 404 from every route and page. Mutations check the Origin header. No decision can set Paid: Verified successful re-opens the payment into `confirming` and the shared finalized RPC verification and `settle_payment` decide, and the audit function refuses a `confirmed` result unless the payment is verified. Verified failed first runs the same verification and can only close a payment whose evidence stayed permanently unverifiable. Verified failed keeps the invoice of an admin-failed payment `processing` (funds may have arrived) and writes the audit row in the same transaction; releasing the invoice is a separate admin function with a mandatory explanation. There is no manual invoice settlement and no admin refund. Every decision (admin id, action, previous and resulting state, review reason, explanation, evidence references, time) goes to an append only table (update, delete and truncate rejected by triggers). The views expose no order transaction, quote, keys or env values. **Residual risk:** admin accounts have no second factor beyond Supabase Auth, see the admin rate limit section below for its limits, and an operator with the service role can still edit the database directly. Create admin rows only through the service role or SQL editor.

### Admin API rate limiting (Final hardening, FEAT-004)
**Threat:** a compromised or scripted admin session, or an anonymous flood, hammers the admin API (evidence scraping, rapid decisions, repeated release attempts).
**Mitigation:** every route under `src/app/api/admin/**` (review list, review detail, decision, failed invoice release, wallet recovery list and decision) calls `guardAdminRoute` first. Order: per IP flood limit, authentication, `admin_users` authorization (non admins and anonymous users still get the same 404), then per administrator and per IP category limits, then the handler, which writes its own audit rows. Rate limiting never replaces authentication, authorization or audit logging, and a limited request never reaches the audited SQL function.
- Defaults per minute: dashboard and payment record reads 60, detailed payment evidence reads 30, administrative modifications 5, verified failed invoice release 3, pre auth IP flood 120. Env names: `ADMIN_RATE_LIMIT_READ_PER_MIN`, `ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN`, `ADMIN_RATE_LIMIT_MODIFY_PER_MIN`, `ADMIN_RATE_LIMIT_RELEASE_PER_MIN`, `ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN`. Valid values are integers 1 to 10000. An invalid value falls back to the default, never to unlimited (`npm run config:check` reports it).
- A route in several categories is charged in each. Detail reads count in read and evidence (30 wins). Release counts in modify and release (3 wins).
- Each category keeps one counter per administrator id and one per IP, so rotating IPs does not lift the per administrator cap and several administrators behind one IP share the IP cap.
- All requests that pass authorization are counted, including invalid bodies and cross site (403) attempts, because the check runs before the handler. Exceeded limits return 429 with `Retry-After` and a generic body. The body and logs contain no admin id, IP, key or limit values (logs record only the category scope). Keys hold the admin uuid and an HMAC of the IP (`RATE_LIMIT_SECRET`).
- Client IP comes from `trustedClientIp` (`src/lib/security/ip.ts`). On Vercel it uses the platform set `x-vercel-forwarded-for` and `x-real-ip` only, validated as an IP. Elsewhere forwarding headers are ignored unless `ADMIN_TRUSTED_PROXY_HOPS` names the number of trusted proxies, and then the entry that many hops from the right of `x-forwarded-for` is used. Otherwise everyone shares one `unknown` bucket, which is stricter, not looser. In production outside Vercel, `config:check` requires `ADMIN_TRUSTED_PROXY_HOPS`, because the shared bucket would otherwise make the per IP limits global. The wallet change routes also use `trustedClientIp`. `/api/wallet/recovery/email-code` has an additional per account limit (3 per 10 minutes) because each call sends an email. The older `clientIp` helper (first `x-forwarded-for` entry) is still used by the remaining non admin limiters and is not spoof resistant on its own. Recovery completion runs from the daily Vercel cron or when the owner calls the complete route, so a recovery can finish up to about 24 hours after the 48 hour mark. The request email says so.
- Shared state: counters are rows in `rate_limit_counters` in Supabase Postgres, updated by the atomic function `consume_rate_limit_window` (`INSERT ... ON CONFLICT DO UPDATE`, migration `20261225000000`, RLS enabled, service role only). All Vercel instances use the same rows, so no process local memory is involved in production. Process memory is used only when `NODE_ENV` is not production and no service role key is set (local development).
- Fail closed: if the counter store cannot be reached the admin route returns 503 with `Retry-After: 30` and does nothing else. This trades admin availability during a Supabase outage for safety (the admin tools need the same database anyway).
**Limitations:** windows are fixed 60 second windows, so a burst straddling a boundary can reach up to twice the limit for a moment. One database round trip per counter is added to each admin request (two per category plus the IP flood counter). Behind a shared NAT or an unconfigured non Vercel proxy, administrators share an IP bucket. Concurrency was verified against PGlite (single connection) in tests. The multi connection behavior of a real PostgreSQL relies on the atomicity of `INSERT ... ON CONFLICT DO UPDATE` and is covered by the real PostgreSQL suite of FEAT-006 when it runs. This does not defend against a distributed attacker who also holds an admin session, and it is not a replacement for a second factor.

### Scheduled reconcile workflow (final hardening, FEAT-007)
**Threat:** the reconcile secret leaks through workflow logs, URLs or a third party action, or an overlapping scheduler double settles a payment.
**Mitigation:** the workflow uses no third party actions, `permissions: {}`, a job timeout, and a concurrency group. The secret lives in GitHub repository secrets, goes only into the `Authorization` header (through a curl config on stdin, not in arguments or the URL), and is never echoed. GitHub masks it in logs. Only the HTTP status and response size are printed. Settlement stays idempotent through the atomic SQL claim, so overlapping Actions, Vercel cron and immediate runs cannot double settle.
**Merchant recovery review:** `/admin/review` calls `GET /api/admin/wallet-recovery` and `POST /api/admin/wallet-recovery/:id/decision`, both behind `guardAdminRoute`. `review_wallet_recovery` locks the request row, refuses the requester (`own_request`), refuses anything not pending (`not_reviewable`, shown as a 409 in the UI), and writes an append only decision (admin, request, decision, explanation, evidence, time) plus an audit event. Approval does not shorten the 48 hour cooldown and cannot move a wallet; rejection prevents automated completion. The list exposes no email, proof or token data.

**Recovery job:** the workflow also runs `recovery` every five minutes against `/api/internal/wallet-recovery/complete`, with the same bearer secret and handling as above (separate concurrency group, no `needs`). The route rejects a missing or wrong bearer with 403 before any work. `complete_wallet_recovery` re-checks the cooldown (`completes_at`), requires merchant review approval where needed, writes the `wallet_recovery_approved` and `wallet_recovery_completed` audit events, and returns `not_pending` on repeat calls, so extra or overlapping runs are idempotent.
**Limitations:** anyone with write access to the repository can edit the workflow and exfiltrate the secrets, so restrict write access and branch protection on the default branch. Rotate `RECONCILE_SECRET` in both places if exposed. Scheduled runs are best effort. Public repository workflow logs are public.

### Settlement tolerance misconfiguration (Phase 6 follow-up)
**Threat:** a mistyped `INVOICE_SETTLEMENT_TOLERANCE_BPS` makes invoices settle as Paid for almost any amount.
**Mitigation:** the value is limited to 0..100 bps (default 50) in the parser, the config checker and a database check. Each invoice stores its own minimum at creation, so a later change does not affect existing invoices.

### Final payment lifecycle review (Phase 6, FEAT-009, 2026-12-10)
Scope: a read-through of the code paths from order creation to settlement and refund, plus the checks below. It is a review by the implementing agent, **not** an independent audit. It did not use live providers, a hosted Supabase project, a browser or a wallet.

| Area | What was checked | Result |
|---|---|---|
| Recipient and amount authority | Recipient resolved server side, order amount and minimum stored server side, signed transaction must equal the ordered message bytes and be signed by the stored payer wallet (`executePayment`) | No defect found |
| Paid only after verification | `settle_payment` is called only from the `verified` branch of `reconcilePayment` after `getSignatureStatus = finalized` and `analyzeFinalizedTransaction`. Jupiter's execute response is stored as evidence only | No defect found |
| SOL and SPL input cap | `analyzePayerSide` computes the input from on-chain data and rejects above the order's authorized amount. Missing evidence goes to Requires Review | No defect found. Evidence parsing is tested on hand built fixtures only |
| Duplicate and replayed signatures | Unique signature index, `signature_in_use`, idempotency keys scoped per payment and request hash | No defect found |
| Ambiguous execute | A timeout moves to Confirming, then immediate verification and persisted retries | No defect found (PGlite and fakes only) |
| Reconcile endpoint | Constant time bearer compare, 403 before work, body ignored, bounded batch, atomic claim and lease | No defect found |
| Status and reconcile routes | `canView` gate, 404 for other users, same origin and rate limit on the POST | No defect found |
| Refunds | Merchant signer bound, exact amount verification at finalized, limits in SQL under a row lock, sign only wallets refused | No defect found. No wallet tested |
| Wallet replacement and admin | SQL guards, single use challenge, append only audit, non admin 404 | No defect found |
| Secrets | `.env.local` is git ignored, `.env.example` has no values, the config check never prints a value (unit test asserts it), logger redacts | No defect found. Grep of the repository and docs for key shaped strings found none |

Observations (not defects, no code change): the manual reconcile route calls `serverEnv()` before its `try` block, so a missing server variable returns the framework's generic 500 without a structured log line. The error message names variable names only, never values. Residual risks already listed above still apply: no old wallet proof on replacement, no admin second factor, PGlite single connection means true parallel claim races are only simulated, and nothing was run against Mainnet. No code defect was found, so no fix or regression test was added beyond the config check tests.

### Configuration verification (Phase 6, FEAT-009)
`npm run config:check` (`scripts/check-config.mjs`, logic in `src/lib/config-check.ts`) is a read only operator check. It reports `ok`, `missing`, `invalid` or `optional_absent` per variable with the rule that failed, and never prints, returns or logs a value, including for invalid values. It checks presence and shape only: it makes no network call, so it cannot prove a key is valid or a plan is entitled. It cannot see Supabase dashboard settings such as SMTP or the redirect allow-list.
### Market data failure logs and the auth callback (fix-tokens-new-account)
`market_data_failure` log lines carry only codes and counts: `code` (for example `coingecko_unavailable`, `rpc_unavailable`), `stage` (`rates`, `prices`, `token_accounts`, `lamports`, `mints`), `causeCode` (the CoinGecko adapter code such as `rate_limited`), `status` (HTTP status), `errorKind` (`timeout`, `http_status`, `schema_invalid`, `network`), `endpoint` (the path template, for example `/onchain/simple/networks/solana/token_price/{addresses}`, never the addresses or query values) and `addresses` (how many were requested). No wallet address, mint list, URL query or API key is logged (unit test asserts it). The API response adds only `source: "market" | "wallet"`.
`/auth/callback` is exempt from the proxy session refresh: the refresh needs no session there, and a stale refresh token cookie from an earlier session on the device made it fail with `refresh_token_not_found` before the code exchange. The proxy also treats a thrown refresh error on other paths as signed out instead of failing the request. The callback logs a failed exchange as `auth_callback_rejected` (info, reason `link` or `browser` only) and never forwards to the destination. Redirect validation is unchanged.

`/auth/confirm` verifies an email token hash on the server (`verifyOtp`). `type` must be one of `recovery, signup, email, email_change, invite, magiclink`, the token hash must match `[A-Za-z0-9_.-]{16,256}`, and the destination is the fixed `/reset-password/update` (recovery). For `signup` and `email` the link only verifies the address: it uses a cookie free Supabase client, revokes the session that `verifyOtp` creates (`signOut({ scope: "local" })`), leaves the opening browser's own session untouched and redirects to `/auth/verified`, so possession of the mail link alone never signs anyone in or continues onboarding. A failed signup or email token redirects to `/auth/verified?result=used`, which does not say whether an account or verified email exists (a used token cannot be told from an unknown one). Other failures redirect to `/login?error=link` and logs `auth_confirm_rejected` (info, reason only). The path is exempt from the proxy session refresh like `/auth/callback`. Token hash links are single use and expire per Supabase settings; a mail scanner that opens the link first can consume it, in which case the user requests a new one.

"I've verified" signs in with `signInWithPassword` using the password still in the sign up form's memory (never stored, never logged; only the email is kept in `sessionStorage`). Supabase refuses unconfirmed addresses, so the sign in itself proves the email is verified, and its own rate limits apply. Onboarding is also enforced server side: `requireAccount` redirects an unfinished account from every `/app` page to `/signup?next=`; login and `/login` resume at the unfinished step. Payment, refund and recipient APIs already refuse an account with no verified wallet (`wallet_required`), and the invoice create, refund, token and account APIs read `onboardingState`.

### API abuse and provider exhaustion
**Threat:** quote/login/public invoice endpoints are spammed.  
**Mitigation:** per-IP/user rate limits, throttling, caching, bounded retries, request size limits, abuse monitoring.

### Secret leakage
**Threat:** API key or SMTP credential reaches client or repository.  
**Mitigation:** server-only environment variables, secret scanning, `.env.example` placeholders only, no secret logs.

### Malicious or compromised frontend
**Threat:** UI misrepresents amount or transaction intent.  
**Mitigation:** server-authoritative quote, clear transaction summary, wallet confirmation, independently verified result, safe API contracts.

### Token search rate limiting (2027-01-05)
**Threat:** name and symbol search triggers CoinGecko and RPC calls, so a script could burn the CoinGecko quota or flood RPC.
**Mitigation:** `POST /api/tokens/search` requires same origin and a completed account, validates input (2 to 64 characters, restricted character set, strict body), and is limited per user (20 per minute) and per client address (`token-search-ip`, 120 per 10 minutes, `trustedClientIp`, skipped when the address is unknown so a proxy misconfiguration cannot lock everyone out). Both use the shared Postgres rate limit store. Results are display data only and never bypass the per payment server checks.

## Security controls

- Supabase RLS and least privilege.
- Server-side input validation.
- CSP and secure response headers.
- Secure cookies and session protections.
- CSRF protection where cookie-based mutation routes require it.
- Rate limiting and abuse controls.
- Dependency scanning and lockfile review.
- Secret scanning.
- Audit trail for wallet changes, payment state changes, invoice settlement, and refunds.
- Data minimization and documented retention.
- Generic external errors; internal structured diagnostics.
- No private key custody or seed phrase handling.

## Privacy

- Collect only information needed for account, merchant, payment, and support functionality.
- Do not expose auth email through public profiles or username resolution.
- Public invoice checkout exposes only invoice and merchant details necessary to pay.
- Provide account data deletion workflow. Account deletion is admin-handled in v1; users can request deletion of app data through the documented process.
- Explain that blockchain transactions are public and cannot be erased from Solana.

## Incident response

For suspected compromised account, incorrect recipient, or inconsistent transaction:
1. Disable affected payment action or token as appropriate.
2. Preserve transaction signatures and audit records.
3. Reconcile chain state.
4. Notify affected account holders through safe channels.
5. Document root cause and corrective action.
6. Do not attempt an on-chain reversal; any refund is a separate transaction signed by the merchant.

## Mobile wallet deeplink flow (implemented, untested on device)
- Ephemeral x25519 keypair per flow. The secret key lives only in `localStorage` (`pd_deeplink_flow:<id>`) for 10 minutes, is single use, and is never put in a URL, sent to the server or logged. The URL carries only an opaque `pd_flow` id.
- The return page strips `data`, `nonce`, wallet key and `pd_flow` from the URL with `history.replaceState` before any await. Referrer-Policy is `strict-origin-when-cross-origin`.
- `redirect_link` must be https on the page origin. Post flow redirects must be relative and not `//`.
- The challenge is issued for the connected address and the signature must verify against it locally. The server still verifies the signature, nonce, domain and expiry, and payments and refunds are still verified on chain. The client is not trusted.
- Residual risk: any script running on the origin can read `localStorage` during the 10 minute window. The old wallet signature for replace wallet (`pd_replace_old_proof`) is also held there, up to 10 minutes. The flow record also holds the dapp secret key, the wallet encryption key and the wallet session token. An unfinished flow is removed by use, Cancel, log out, or an expiry purge, which runs when the next flow starts or the return page loads. Read-time expiry rejects an expired record but does not delete it until one of those runs, so on a device where the user does nothing further it can remain in `localStorage`. The connected address on the connect response is unauthenticated until the signature or server checks pass.
- Unverified: 4096 character URL cap, Backpack response parameter name, behavior of each wallet on device.

## Guest invoice checkout and return destinations (checkpoint 2)
- Open redirect: one allowlist validator for every post-auth destination (see AUTH_WALLET.md). Tested with a corpus of encoded, protocol-relative, backslash, control character, traversal and unknown-route inputs.
- Guest scope: the guest endpoints accept a wallet and idempotency key only. The server picks recipient (immutable invoice snapshot), amount, currency and tolerance. Any other mint is refused. The swap engine refuses a payer without an account, so there is no guest swap and no Jupiter call.
- Enumeration: every non-payable or unknown invoice gives an identical response on the page, the public GET and the order endpoint. Public routes are rate limited per address, the order route also per reference, and unauthenticated payment status reads per address.
- Data exposure: the public projection has no customer information, internal ids, merchant account identity or wallet. The merchant wallet is shown only on the guest order review, from the immutable snapshot.
- Funds: the guest wallet signs a server-built transfer whose message the server compares byte for byte before broadcast. Settlement needs finalized on-chain verification. A broadcast error never marks a payment failed or paid.
- Residual risk: whoever holds a guest payment reference can read its receipt and status (same model as before). The guest SOL balance for the network fee is not pre-checked; the wallet simulation reports it.

## QR scanner (checkpoint 5)
- Parser (`src/lib/qr/parse.ts`) is an allowlist: own origin, `/i/<ref>` or `/u/<name>`, no query, fragment, credentials, percent escapes, dot segments, non-ASCII or control characters, 512 character cap. External URLs and other schemes (javascript:, data:, solana:, intent:) are rejected and never opened. Only a reference or username is taken from a payload.
- Camera: `Permissions-Policy: camera=(self)`, microphone and geolocation stay off. Permission is requested only after the user opens the scanner. All tracks are stopped on close, completion, unmount, failed start and late stream arrival. One scanner at a time. Same value is delivered once per 3 second cooldown.
- Decoder `jsqr` runs on the main thread, so CSP needs no worker or WASM allowance. See D-22 for the supply-chain note (last release 2021, no dependencies).
- Not verified on real devices.

## Approved decisions phase (2026-12-30)
- **Execute without credentials:** `POST /api/payments/execute` answers `401` before any lookup when there is no session and no `guestWallet` field, so the answer does not reveal which payments exist. Credentials that do not match give the uniform `404`. The `guestWallet` proof is a claim checked by the payment (signed message and ordered wallet), not a secret: it is the payer address, visible to the merchant and on chain. The 401/404 split is therefore not an authentication control for guests. The controls are the unguessable payment reference and the payer signature over the ordered transaction.
- **Public order rate limit (D-28, D-33):** per caller (trusted IP hash) and per invoice, fixed 60 second windows in shared Postgres, fail closed. The invoice backstop is charged only for callers still within their own limit, so one IP cannot exhaust it. There is no wallet keyed bucket: a wallet address is public, so such a bucket would let a third party lock a payer out. Rejected requests (unknown, expired, cancelled, paid) cannot use up a real payer's allowance and use a separate flood bucket. Limits: a burst across a window edge can reach twice the limit; with no trusted IP the IP bucket is skipped and only the invoice backstop applies, so production must set `ADMIN_TRUSTED_PROXY_HOPS`.
- **Underpayment protection (D-25):** swap input is sized from the worst case output after slippage. Not a guarantee: finalized verification remains the only source of Paid.
- **Transfer fee tokens (D-26):** rejected unless the server flag is on. The add-on is conservative; live behavior NOT VERIFIED.
- **SOL fee check (D-30):** a direct transfer is refused when the payer cannot pay the fee and rent. It reads RPC at order time and can change before signing.
- **Replace wallet stash:** the browser stash of the old wallet proof records the signed in user (`ownerId`); another account's page discards it.
- **Preferred currency:** the column is written only by a service role function that re-validates the code. It is not in the authenticated update grant.
- **Migration safety (D-32):** the Payment Request removal stops on duplicate confirmed payments and never rewrites payment records to resolve them. It deletes request data and only never-submitted request attempts (no signature, status initiated, awaiting_signature, failed or expired); in-flight and signed payments are kept and detached. The `payment_events` append only trigger is disabled and re-enabled inside one `DO` block, so a failure rolls both back.
- **Landing page:** no scanner and no camera request.

## Embedded wallets and address recipients (2027-01-10)
- Address recipients: only nonexistent or System owned non-executable accounts. Programs, token accounts, mints and other owners are refused so funds cannot be sent to an address that cannot be spent. Fails closed, rechecked at order creation, own wallet refused. The client never sends a plain recipient wallet, only a signed reference.
- Solana Pay: transfer requests only, transaction requests refused (a transaction request could ask for an arbitrary signed transaction).
- Send as is verification is done on finalized chain data, not on the client.

## Openfort embedded wallets and the passkey check (2027-01-11)
- **No secret:** Paydeck needs only the Openfort publishable key and the Shield publishable key (public). No Openfort secret key is read or stored anywhere.
- **Public RPC rule:** the browser RPC is `NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL` (https only, no credentials, query or fragment) or the public default for the cluster. It is never the server `SOLANA_RPC_URL`, which may hold a key. `config:check` flags equality.
- **CSP:** only when the feature is enabled, `frame-src` and `child-src` add `https://embed.openfort.io`, and `connect-src` adds `https://api.openfort.io`, `https://embed.openfort.io`, `https://shield.openfort.io` and the browser RPC origin (https and wss). Everything else is unchanged (nonce based `script-src`, `frame-ancestors none`). The proxy cannot read the database, so with keys set and the migration missing the hosts are allowed but nothing loads. Add the production and preview origins as allowed origins in the Openfort dashboard.
- **Prebuilt UI hidden:** only `src/features/embedded/openfort-host.tsx` imports `@openfort/react`, and only `OpenfortProvider`, `useUser`, `useSignOut`, `useSolanaEmbeddedWallet`, `ChainTypeEnum`, `RecoveryMethod`, `ThirdPartyOAuthProvider`. `tests/unit/openfort-no-ui.test.ts` fails if the button, UI hooks, funding hooks, send screens, auth hooks or fee sponsorship appear. Caveat: `OpenfortProvider` internally mounts the SDK modal component (closed). Paydeck never opens it. This is verified by source scan only, not in a browser.
- **Server verification of embedded signing:** the server builds every transaction. Refund submit requires the signed message to equal a message rebuilt from the stored refund. The server then submits and verifies on finalized chain data.
- **Key export exposure:** Export key returns the private key to Paydeck's page code in the browser. It is hidden until Reveal is tapped (after a fresh Paydeck passkey confirmation when that check is on), shown for 30 seconds and never sent to Paydeck's server. Openfort's own Export key screen also gives the key to page code, so it is no better (D-42). Unlike an iframe-only display, the page code does see it, so an XSS would be able to read it. The passkey confirmation before Reveal runs in browser code only: the export is a direct Openfort SDK call, so a stolen session can skip the Paydeck UI. It is a speed bump and a second factor only against someone driving the Paydeck UI. Openfort's own recovery verification is the real gate. When the passkey setting cannot be read, Reveal stops instead of skipping the confirmation.
- **Passkey check (WebAuthn, no library):** challenge from the server (32 random bytes, stored as SHA-256 hash), single use (consumed atomically before the signature is checked), 180 second expiry, bound to the account, the payment or refund reference and the purpose. Checks `clientDataJSON` type, challenge, exact origin, no `crossOrigin`, `rpIdHash`, user presence and user verification flags, and the signature over `authenticatorData || SHA-256(clientDataJSON)` with Node crypto (ES256 or RS256). The signature counter must increase when either side is above zero. Registration trusts the public key reported by the browser (`getPublicKey`) and relies on a proof of possession assertion before the check is switched on.
- **Fail behaviour:** enforced only for embedded wallet accounts. Before the migration the feature is hidden and nothing is enforced. If the state cannot be read for an embedded account the send is refused with 503 (fail closed).
- **Known limitation:** if the passkey is lost the owner cannot send from Paydeck or turn the check off with the passkey. The ways out are the email reset below, or Export key, move funds, then replace the wallet.
- **Email reset (D-43):** a stolen session alone cannot remove the check. A reset needs a sign in within 15 minutes, a one time code sent to the REGISTERED email (15 minute single use proof, never an address from the request), then a 48 hour wait (`completes_at` fixed by a database check constraint). The check stays on and enforced during the wait. The owner is emailed at request and at completion and can cancel at any time. Completion is atomic and skipped (`superseded`) if the check was changed after the request. Someone with the inbox and a fresh sign in can still start a reset, so the wait and the emails are the protection. The warning email goes to the same inbox the requester just proved control of, so an attacker with the inbox also reads it. The independent signal is the owner seeing the pending reset in Settings, where it can be cancelled. Cancel has no rate limit (it is idempotent and only removes a pending request), so neither a flood of other reset calls nor a flood of cancel calls can block the owner. Cancel still needs a sign in within 15 minutes (kept: it uses the same guard as the rest, and the email tells the owner to sign in). Audit: `passkey_reset_requested`, `passkey_reset_cancelled`, `passkey_reset_completed`, `passkey_reset_superseded`, `passkey_reset_failed`.
- **rpId:** the host of `NEXT_PUBLIC_APP_URL`, so passkeys do not carry over to preview or other hosts.
- **Audit:** `passkey_check_enabled` and `passkey_check_disabled`.
- **Dependencies:** `npm audit --omit=dev` reports 10 low severity findings, all transitive through `@openfort/react` to `@openfort/openfort-js` to `@ethersproject/*` to `elliptic` (GHSA-848j-6mx2-7j84, no fix available). 0 moderate, 0 high, 0 critical. See D-41.
- **Unverified:** everything that needs a browser, a real Openfort project, a real authenticator or live services (list in TESTING.md).

## Wallet added guard instructions (D-44, D-45)
- Order binding is exact message bytes. The only exception is a direct transfer (`direct_usdc`, `direct_token`) where Phantom has appended Lighthouse assertion instructions, which Phantom documents. `src/lib/solana/message-compare.ts` accepts that only when the version, blockhash, fee payer and signers are unchanged, there are no lookup tables, every ordered instruction is present unchanged and in order, and each extra instruction calls the Lighthouse program with accounts that keep their ordered flags or are new read-only non-signers.
- Any other program, a new signer or writable account, a changed flag, a missing or edited ordered instruction, or a modified Jupiter swap is refused with 422 `order_binding`. Nothing is sent to Jupiter or RPC and the payment stays `awaiting_signature`.
- Logs for a refusal name the failed check and, for a message difference, program ids and counts only.
- D-45 extends this to Jupiter swaps from metis, dflow and okx, which use v0 messages with address lookup tables. The lookup table entries must be identical (table address, writable and readonly indexes, order). Loaded accounts are compared as table and index, so appended static keys cannot hide a change. An added instruction cannot load a new account from a table. A modified swap must be fully signed and is sent to `/execute`, then once through the server RPC with the same bytes if `/execute` refuses without sending. Nothing is rebuilt or signed by Paydeck. JupiterZ swaps are refused when modified, because the market maker signed the original message.
- A swap that fails on chain because an assertion failed is recorded as failed, never paid, and is not retried automatically. Paid still requires finalized balance deltas.

## Wallet signing hardening (D-46)
- Principle unchanged: the server builds every transaction and message and accepts a signed result only if it matches the order, with the narrow exceptions below. See WALLET_SIGNING_AUDIT.md.
- ComputeBudget `SetComputeUnitLimit` and `SetComputeUnitPrice` added or changed by a wallet are accepted on direct transfers and aggregator swaps when they have no accounts, correct data length, at most one of each, limit at most 1,400,000 units and limit times price at most 5,000,000 lamports. This bounds the extra SOL fee a wallet can add. The SOL fee check does not include a wallet added priority fee. Any other added program, a replaced blockhash, a changed version, signer or lookup table entry, and any JupiterZ change are refused.
- Message signing accepts the exact server text, or that text wrapped in the Solana off-chain header with the signing address. Nonce, domain, expiry, purpose and address bindings come from the stored challenge. A header cannot carry other text.
- `wallet_signing_refused` logs wallet name, platform, flow and rule. The wallet name and platform come from the client, are not trusted and decide nothing. No keys, addresses, amounts or transaction data.
- A refusal sends nothing. A transaction that fails on chain is `failed`, never resubmitted.
- `SIWS_DOMAIN` must equal the page host including port, because Phantom rejects other domains before showing a prompt.
- Limitation: wallet behavior that vendors do not document cannot be guaranteed. Such cases are refused safely and can block a payment.

## Lookup tables resolved by effect (D-47)
- Order binding for a wallet modified message compares what the message does, not how it is packed. Both messages are resolved to real addresses. Lookup table contents are read by the server through its own Solana RPC (confirmed commitment, owner and layout checked). They are never taken from the client. A table that cannot be read or parsed, or an index out of range, refuses the message (`lookup_table_unresolved`). Nothing is sent.
- Accepted: the version, blockhash, fee payer and signers are unchanged, every ordered instruction is present, in order, with the same program, data, account addresses and flags, and no account of the signed message gained a signer or writable flag it did not have in the ordered message, including accounts no instruction uses. Added instructions are limited to Lighthouse and ComputeBudget (D-46 caps) and may use only read-only non-signer accounts or accounts already in the ordered message with the same flags.
- Refused: a table entry that resolves to a different address in an ordered instruction, an ordered account made writable or a signer, any new writable or signer account, an added program that is not on the allowlist (including an added Associated Token Account creation), and an address listed twice. This replaces the D-45 rule that lookup table entries must be identical.

## Receipt files and access (receipt redesign)

- The receipt pages, the PNG and the PDF share one access function (`src/lib/receipt/access.ts`): a participant, or a guest payment through its unguessable reference. Any other case is the same 404, so a reference cannot be probed for existence.
- The PNG and PDF are rendered on the server from stored values only. They send `Cache-Control: private, no-store, max-age=0`, so no shared cache or CDN keeps a receipt, and `Content-Disposition: attachment`. They contain no email address, secret or fiat estimate.
- Rendering costs CPU, so the routes use the existing rate limit store (`receipt-file`, 20 per minute per account or per hashed address). Token logos are fetched server side while rendering a file (see below). Font files are read from the repository, never from a URL.
- Residual risk is unchanged: whoever holds a guest payment reference can read its receipt, now also as a file.
- Logo fetch (`src/server/receipt/logo.ts`): the server downloads the token logo for the file. The URL comes from the CoinGecko lookups, never from the request, and must pass `safeTokenImageUrl` (https, no credentials, host in `TOKEN_IMAGE_HOSTS`). Redirects are not followed automatically: each hop (3 at most) is checked against the same allowlist, so a redirect to another host ends the attempt and cannot reach internal addresses. Limits: 2 second timeout, 256 KB cap (declared and streamed), content type must be PNG or JPEG and match the file signature. Any failure leaves the letter badge. Hits are cached in process for 6 hours and misses for 1 minute, so downloads cannot drive repeated outbound requests. The bytes are embedded as a data URL and never returned as a link.
