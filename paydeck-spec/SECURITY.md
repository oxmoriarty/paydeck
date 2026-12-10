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
**Mitigation:** the replacement needs a session and verified email, a fresh 300 second single use challenge bound to the account and new address, and a valid signature from the new wallet over a server rebuilt message (domain, nonce, expiry, address). Consumption, the wallet swap and the audit row happen in one SQL transaction (`replace_wallet`, service role only). Clients have no write grant on `wallets`, and a trigger blocks address changes outside the function even for service role. Addresses linked to any account are rejected. Historical payments, refunds and invoices keep their recipient snapshots. **Residual risk:** no proof of control of the old wallet and no notification email yet, so a hijacked session can redirect future payments. The audit row records the change. Add an email notification once SMTP is live.

### Admin Review abuse (Phase 6, FEAT-007)
**Threat:** a merchant or other signed in user reaches the admin tools, an admin or a compromised admin session marks a payment Paid or rewrites history, or the dashboard leaks secrets.
**Mitigation:** admin authority comes only from the `admin_users` table (enabled row, checked server side with the id returned by Supabase Auth `getUser`). Client metadata, JWT `user_metadata`, `account_type` and merchant status are never read. `admin_users` and `payment_review_decisions` have RLS enabled and no grants for `anon` or `authenticated`. Every admin SQL function is service role only and checks the admin id again. Non admins get 404 from every route and page. Mutations check the Origin header. No decision can set Paid: Verified successful re-opens the payment into `confirming` and the shared finalized RPC verification and `settle_payment` decide, and the audit function refuses a `confirmed` result unless the payment is verified. Verified failed first runs the same verification and can only close a payment whose evidence stayed permanently unverifiable. There is no manual invoice settlement and no admin refund. Every decision (admin id, action, previous and resulting state, review reason, explanation, evidence references, time) goes to an append only table (update, delete and truncate rejected by triggers). The views expose no order transaction, quote, keys or env values. **Residual risk:** admin accounts have no second factor beyond Supabase Auth, there is no admin rate limit, and an operator with the service role can still edit the database directly. Create admin rows only through the service role or SQL editor.

### API abuse and provider exhaustion
**Threat:** quote/login/public invoice endpoints are spammed.  
**Mitigation:** per-IP/user rate limits, throttling, caching, bounded retries, request size limits, abuse monitoring.

### Secret leakage
**Threat:** API key or SMTP credential reaches client or repository.  
**Mitigation:** server-only environment variables, secret scanning, `.env.example` placeholders only, no secret logs.

### Malicious or compromised frontend
**Threat:** UI misrepresents amount or transaction intent.  
**Mitigation:** server-authoritative quote, clear transaction summary, wallet confirmation, independently verified result, safe API contracts.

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
