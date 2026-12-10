# Paydeck

Paydeck is a non custodial payment app on Solana Mainnet. A payer pays with an eligible token. The recipient receives USDC in their own verified wallet. Swaps go through Jupiter. Market data comes only from CoinGecko. Solana RPC is used only to inspect and verify transactions. There is no custom on chain program and no Solana Pay.

A payment is shown as Paid only after the backend reads the finalized transaction from Solana and the amounts match. Nothing the browser or a provider reports is trusted for that.

## Status

All code phases through Phase 5 are implemented and tested against labelled test doubles and an in process Postgres. **Nothing has been run against live providers, a hosted Supabase project, real wallets or Mainnet.** The full list of unverified gates and the steps you need to take is in [`paydeck-spec/HANDOFF.md`](paydeck-spec/HANDOFF.md) under "Kiro, Phase 5".

## What is in this repository

| Path | Contents |
|---|---|
| `src/app` | Next.js App Router pages and API routes |
| `src/features` | Client components (checkout, refunds, onboarding, landing mockups) |
| `src/lib` | Pure logic: payment state rules, quote math, Solana parsing and verification, CoinGecko and Jupiter adapters |
| `src/server` | Server only wiring (Supabase service client, provider clients, services) |
| `supabase/migrations` | Database schema, RLS, and the SQL functions that hold the payment and refund rules |
| `tests` | Vitest unit and integration tests (integration runs the real migrations on PGlite) |
| `paydeck-spec` | The approved specification, decisions log, tasks, handoff notes |
| `.kiro` | Developer tooling only: the CoinGecko MCP server, the CoinGecko Docs MCP server and the CoinGecko agent skill used while building. It is not part of the app. Nothing in it runs at runtime or ships to users. |

## Requirements

- Node.js 22 or newer and npm 11
- For a real deployment: a Supabase project, a CoinGecko API key, a Solana RPC URL, a Vercel project and a Gmail account for auth email. All must be free, no card options (see `paydeck-spec/DEPLOYMENT.md`).

## Run locally

```bash
npm install
cp .env.example .env.local   # then fill in values, never commit this file
npm run dev
```

The app builds and its tests pass without any secrets. Server features that need a provider return a clear "not available yet" response until you configure it.

## Environment variables

All names are in `.env.example`. Server only values must never use the `NEXT_PUBLIC_` prefix.

| Variable | Needed for | Notes |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` | Everything | Exact origin of the deployment. Used for the same origin check on every mutation. |
| `NEXT_PUBLIC_SOLANA_NETWORK` | Everything | `mainnet-beta`. |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Auth, RLS reads | Public by design. RLS protects the data. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server writes | Server only. Bypasses RLS. |
| `SIWS_DOMAIN`, `SIWS_URI` | Wallet sign in | Host and origin of the deployment. |
| `RATE_LIMIT_SECRET` | Rate limits, recipient references | At least 16 random characters. Rotating it invalidates open recipient references. |
| `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL` | Token eligibility, FX | Demo: `https://api.coingecko.com/api/v3`. Plan access is unverified (D-01). |
| `JUPITER_API_KEY`, `JUPITER_API_BASE_URL` | Swaps | The keyless tier is documented but unverified on Mainnet. |
| `SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URL` | Verification, account checks, refunds | A free no card provider has not been chosen (D-02). The fallback URL is not wired into the code yet. |
| `SOLANA_USDC_MINT`, `SOLANA_USDC_TOKEN_PROGRAM` | Settlement | Pre filled with the verified Mainnet USDC mint and the classic token program. |
| `PAYMENT_ORDER_EXPIRY_SECONDS` | Orders | 15 to 600, default 60. |
| `INVOICE_SETTLEMENT_TOLERANCE_BPS` | Invoices | Integer 0 to 100 basis points, default 50 (approved, D-06). Invalid values are rejected. |
| `RECONCILE_SECRET`, `CRON_SECRET` | Reconciliation sweep | At least 24 characters. Leave both empty to disable the sweep route. |

## Commands

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # vitest run (unit and PGlite integration)
npm run build       # next build
```

Run all four before you commit. See `paydeck-spec/TESTING.md` for what the tests cover and the Mainnet checks that tests cannot replace.

### About the tests

- Integration tests apply every file in `supabase/migrations` to PGlite (Postgres in process) with a small shim for Supabase roles and `auth.uid()`. They test RLS, state transitions, settlement and refund limits. They do not replace running the migrations on a hosted Supabase project.
- Jupiter, CoinGecko and Solana RPC responses are hand built fixtures that follow the documented formats. They are labelled as fixtures and are not Mainnet data.
- PGlite uses one connection, so truly parallel transactions are not exercised.

## What you need to do

1. Create a Supabase project, apply `supabase/migrations/*.sql` in order, and run the RLS checks.
2. Configure Gmail SMTP in Supabase Auth and send a test verification and reset email (D-09).
3. Get a CoinGecko key and smoke test the endpoints (D-01).
4. Choose a free no card Solana RPC provider and record its limits (D-02).
5. Deploy to Vercel with the variables above, then follow the smoke test in `paydeck-spec/DEPLOYMENT.md`.
6. Decide the invoice tolerance (D-06).
7. Test Phantom and Solflare on desktop and mobile, then run one low value Mainnet payment and one refund (D-03, D-04).
8. Add the GitHub repository secrets `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET` (optionally `PAYDECK_RECOVERY_URL` for five minute wallet recovery completion). The five minute backup workflow `.github/workflows/reconcile.yml` is already in the repository (see `paydeck-spec/DEPLOYMENT.md`).

The exact checklist with expected results is in `paydeck-spec/HANDOFF.md`.

## Security notes

- The browser never receives provider keys, the service role key, or another user's wallet address.
- Every mutation checks the Origin header, the session, ownership, and a rate limit.
- Row Level Security is on for every table. Clients cannot insert invoices or refunds. The server creates them through SQL functions that clients cannot call.
- A Content Security Policy with a per request nonce is set in `src/proxy.ts`. Styles still allow inline rules.
- Logs are one JSON line per event and pass through a redaction filter (`src/lib/log.ts`).

## Refunds

A refund is a new USDC transfer that the merchant signs. It goes to the verified payer wallet of the original payment, never to an address from the browser. The total of refunds cannot exceed the verified received amount. The server builds the transaction, the merchant wallet signs and sends it, and the backend marks it refunded only after reading the finalized transfer. There are no automatic refunds. The wallet must support the Wallet Standard `solana:signAndSendTransaction` feature.
