# System Architecture

## 1. High-level components

**Frontend**
- Next.js + React + TypeScript.
- Tailwind CSS.
- Lucide icons.
- Responsive public landing page and authenticated application.
- Wallet connection through Solana Kit and Wallet Standard-compatible tooling; mobile wallet connection/deep-link support where verified.

**Application backend**
- Next.js server-side API routes or equivalent server-only application layer.
- Authentication/session validation.
- Username resolution.
- Invoice lifecycle (Merchant Invoices) and the shared payment engine used by Normal Pay.
- CoinGecko market-data adapter.
- Jupiter order/execute adapter.
- Wallet challenge creation and verification.
- RPC account inspection and independent transaction verification.
- Background reconciliation jobs.

**Persistence**
- Supabase Auth.
- Supabase PostgreSQL.
- Row Level Security (RLS).
- Private storage buckets only if a later approved feature requires file storage. No file upload is required for core v1.

**External services**
- CoinGecko API: exclusive market-data provider.
- Jupiter Swap API V2: swap order construction and execution only.
- Solana RPC: on-chain reads and verification only.
- External wallet providers: connection and user signing.
- Gmail SMTP: Supabase Auth email delivery.
- Vercel: deployment target.
- Supabase Free: initial auth/database target.

## 2. Provider boundaries

| Capability | Authoritative component | Prohibited substitution |
|---|---|---|
| Token discovery | CoinGecko | Jupiter |
| Price, liquidity, volume, market history | CoinGecko | Jupiter or RPC |
| On-chain mint owner/extensions | Solana RPC | CoinGecko |
| Token account balances | Solana RPC | Market-data API |
| Executable swap route | Jupiter | CoinGecko |
| Transaction construction/execution | Jupiter | CoinGecko |
| Independent transaction settlement verification | Solana RPC + backend logic | Client or Jupiter response alone |
| Recipient resolution | Backend database | Client-supplied wallet |
| Authentication | Supabase Auth + SIWS verification | Client-only checks |

The app must not use Jupiter for token metadata or market intelligence. A Jupiter route is an execution feasibility check only.

## 3. Suggested application layers

- `app/`: Next.js routes and page composition.
- `components/`: presentation components.
- `features/auth/`
- `features/wallet/`
- `features/payments/`
- `features/invoices/`
- `features/requests/`
- `features/merchant/`
- `lib/coingecko/`
- `lib/jupiter/`
- `lib/solana/`
- `lib/supabase/`
- `lib/security/`
- `lib/validation/`
- `server/services/`
- `server/repositories/`
- `server/jobs/`
- `supabase/migrations/`
- `tests/unit/`, `tests/integration/`, `tests/e2e/`

These are recommendations, not a requirement to force a rigid directory layout. Preserve clear server/client boundaries.

## 4. Technology baseline

| Layer | Approved baseline |
|---|---|
| Framework | Next.js |
| UI | React + TypeScript |
| Styling | Tailwind CSS |
| Icons | Lucide |
| Auth | Supabase Auth |
| Database | Supabase PostgreSQL + RLS |
| Market data | CoinGecko API |
| Swap execution | Jupiter Swap API V2 `/order` + `/execute` |
| Solana interaction | Solana Kit + Wallet Standard-compatible integration |
| Hosting | Vercel |
| Email | Gmail SMTP configured through Supabase custom SMTP |

Use current stable, mutually compatible versions at implementation time. Record exact versions in the lockfile and `CHANGELOG.md`. Do not blindly install outdated wallet adapters or deprecated Commerce Kit packages.

## 5. Runtime data flow

1. Client requests market/token data from the application's server.
2. Server obtains and caches CoinGecko data; API keys remain server-side.
3. Client selects a token and enters payment details.
4. Server resolves recipient and validates payment context.
5. Server rechecks token eligibility and amount-aware market thresholds.
6. Server requests a Jupiter `/order` using the payer as taker and recipient wallet as `receiver`.
7. Client displays quote, fees, price impact, rent if applicable, and total cost.
8. User signs the returned transaction in their wallet.
9. Signed transaction and `requestId` are sent to server-side `/execute` integration.
10. Backend stores transaction state and independently verifies on-chain details.
11. Only after required finality and validation does backend settle the payment/invoice.
12. Reconciliation job repairs state if an execution response or webhook-like signal is missed.

### Admin Review (Phase 6, FEAT-007)
Internal tool at `/admin/review` (pages) and `/api/admin/review` (routes). `src/server/admin` resolves the session user and checks `is_payment_admin` through the service role. `src/lib/admin/review.ts` holds `AdminReviewStore` and `decideReview`. Verified successful and Verified failed call `admin_reopen_for_verification`, then the shared `runReconcileAttempt(..., "manual")` (RPC verification and `settle_payment`), then record the audit row with the real resulting state. Inconclusive results go back to Requires Review through `admin_restore_review`.

## 6. Deployment topology

- Vercel hosts the Next.js application and server routes.
- Supabase hosts Auth and PostgreSQL.
- CoinGecko and Jupiter are called from server-side adapters where secrets, throttling, and caching can be controlled.
- Solana RPC provider is configurable, with primary and optional fallback endpoints.
- Background reconciliation must use a reliable scheduled mechanism available within approved free-tier constraints. Verify platform scheduling limits and do not assume a paid feature.

## 7. Operational constraints

- Supabase Free has finite database capacity and may pause after inactivity. Verify current plan limits before deployment.
- Gmail SMTP has sending limits. Test signup verification and password-reset delivery.
- Vercel Hobby terms may restrict commercial usage. User has approved Vercel for the hackathon deployment; verify applicable terms and do not represent it as a guaranteed production commercial hosting arrangement.
- Public Solana RPC is rate-limited and not suitable as a production assumption.
- CoinGecko API access, rate limits, endpoint availability, and plan terms must be verified against the user's actual plan.
- Jupiter free API-key limits require server-side throttling and graceful handling.
