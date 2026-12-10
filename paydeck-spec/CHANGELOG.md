# Changelog

## 2026-12-10 - Phase 2 CoinGecko data and token eligibility (branch build-paydeck)
- Added typed CoinGecko adapter (`src/lib/market/coingecko-client.ts`): Zod validated responses, bounded retries with jitter, Retry-After handling, plan restriction and auth error mapping, key sent only in a header.
- Added per-mint snapshots with a deterministic single pool rule, TTL caches, the 2 and 5 minute freshness policy, and no fallback provider (`src/lib/market/`).
- Added eligibility rules (USD 50,000 liquidity, USD 10,000 24h volume, mint mapping, freshness, price impact 0.5% warn and 1% reject, amount aware) with exact bigint decimal math.
- Added Token-2022 inspection (`src/lib/solana/mint-policy.ts`, `rpc-mint.ts`): transfer fee, transfer hook, confidential transfer, non-transferable and unknown extensions are rejected.
- Added NGN, USD, EUR conversion from CoinGecko `/exchange_rates` (D-07).
- Added `GET /api/tokens`, `POST /api/tokens/eligibility`, `/app/tokens` token selector, rate limit policies, snapshot writes to `token_eligibility_snapshots`.
- Plan access and cache cadences are unverified (D-01). Tests use clearly labelled fixtures only.

## 2026-12-10 - Phase 0 and Phase 1 implementation (branch build-paydeck)
- Scaffolded the app at the repo root: Next.js 16.5, React 19, TypeScript 6, Tailwind 4, Lucide, Supabase JS and SSR, Zod, tweetnacl, bs58, Wallet Standard packages, Vitest 5, PGlite (test only). Exact versions are in `package-lock.json`.
- Added `supabase/migrations/20261211000000_foundation.sql`: all DATABASE.md core tables, `audit_events`, `rate_limit_counters`, RLS on every table, column level grants, atomic `consume_wallet_challenge` and `consume_rate_limit` functions.
- Added email/password signup, email or username login, password reset, SIWS challenge and verify, five step onboarding, audit events, database backed rate limiting, security headers.
- Added unit and integration tests (RLS, SIWS, rate limits, challenge consumption).
- Recorded USDC mint and token program verification (D-05) and CoinGecko tooling evidence.
- Wallet replacement (`wallet-link` purpose) is not implemented and returns 501.

## 2026-12-10 — Product named Paydeck
- Approved Paydeck as the official product name.
- Updated product identity and branding references across the specification.
- Preserved all previously approved technical, security, payment, and agent workflow decisions.

## 2026-12-10 — Specification baseline created
- Consolidated approved product scope and payment rules.
- Documented CoinGecko/Jupiter/RPC separation.
- Added auth, wallet, invoice, guest checkout, refunds, and verification requirements.
- Added Token-2022 compatibility policy.
- Added wallet compatibility target matrix.
- Added agent responsibilities and phase-based workflow.
- Added approved visual system and public landing page requirements.
- Recorded unresolved provider and implementation verification gates.

Implementation changes should be added above this entry using date, summary, and relevant commit references.
