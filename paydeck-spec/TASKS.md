# Task Tracker

This file is the live implementation tracker. Initial state is **Not started** for all tasks; update it as work is performed. Do not infer completion from this specification.

| Phase | Task | Owner | Status | Evidence / Notes |
|---|---|---|---|---|
| 0 | Repository and runtime readiness | Kiro | Completed | Next.js 16, React 19, TS 6, Tailwind 4, Vitest 5 scaffolded at repo root. Node 22.23.4, npm 11.4.2. `npm run typecheck && npm run lint && npm test && npm run build` pass. |
| 0 | CoinGecko agent tooling setup for Kiro | Kiro | Completed with limitation | MCP and Docs MCP configured in `.kiro/settings/mcp.json`, skill at `.kiro/skills/coingecko`. Both servers answered real lookups (see HANDOFF.md, 2026-12-10). Kiro's native MCP tool calls were not available in this sub-agent session, so the lookups used direct JSON-RPC to the same servers. |
| 0 | CoinGecko agent tooling setup for Antigravity | Antigravity | Not started | |
| 0 | CoinGecko agent tooling setup for Codex | Codex | Not started | |
| 0 | Verify CoinGecko plan/endpoints | Kiro + user | Blocked on user | No CoinGecko API key available. Keyless MCP price lookup worked for usd-coin in USD, NGN, EUR. Plan, onchain endpoints and rate limits are unverified (D-01). |
| 0 | Select free no-card RPC provider | Kiro + user | Blocked on user | Not selected. Public mainnet RPC answered getAccountInfo for dev only (D-02). |
| 0 | Verify Jupiter V2 schemas and limits | Kiro | Completed from docs, Mainnet behavior unverified | Docs read 2026-12-10 (URLs in HANDOFF.md). Conflicts and gaps listed there. One keyless quote-only `/order` call returned 200. D-04 receiver and ATA behavior still needs a low value Mainnet transaction. |
| 0 | Verify canonical USDC mint/program | Kiro | Completed | Mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v, owner program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA, 6 decimals. Sources and date in DECISIONS.md D-05. |
| 1 | Supabase foundation and migrations | Kiro | Completed (not applied to a live project) | `supabase/migrations/20261211000000_foundation.sql`. Applied and tested only against in process Postgres (PGlite). No Supabase project exists yet. |
| 1 | RLS and security tests | Kiro | Completed | `tests/integration/rls.test.ts` (36 tests: owner, unrelated user, guest, service role) and `db-functions.test.ts`. Run on PGlite with a Supabase auth shim, not on hosted Supabase. |
| 1 | Email/password and username auth | Kiro | Implemented, live flow unverified | Signup, login by email or username, reset, logout. Needs a Supabase project and Gmail SMTP to run end to end (D-09). |
| 1 | SIWS challenge and verification | Kiro | Implemented, wallet flow unverified | Server logic unit tested with test keypairs. Not tested with Phantom or Solflare. wallet-link purpose returns 501. |
| 1 | Five-step onboarding | Kiro | Implemented, live flow unverified | Account, verify email, username, account type, wallet. Not run against a live Supabase project or real wallet. |
| 2 | CoinGecko adapter and caching | Kiro | Implemented, live access unverified | Typed adapter, retries, TTL cache, freshness policy, FX (D-07). Tested with labelled fixtures only. No key, plan access unverified (D-01). |
| 2 | Token eligibility rules | Kiro | Implemented, route check added in Phase 3 | All rejection cases and boundaries tested. `POST /api/tokens/eligibility` now returns `eligible` using a Jupiter quote-only route check (503 if Jupiter is unavailable). List level screening without an amount still returns `pending_route`. Token selector UI at `/app/tokens`. |
| 2 | Token-2022 extension checks | Kiro | Implemented, tested on fixtures | Classic and metadata-only pass. Transfer fee, hook, confidential, non-transferable and unknown extensions rejected. Not run against live RPC. |
| 3 | Jupiter order/execute | Kiro | Implemented, tested with fixtures, Mainnet unverified | `src/lib/jupiter/`, `POST /api/payments/order` and `/execute`. Throttle, 429 backoff, no retry of ambiguous `/execute`. |
| 3 | Receiver and ATA handling | Kiro | Implemented, tested with fixtures, Mainnet unverified | Receiver is the server resolved verified wallet. ATA existence and rent read from RPC. Per router ATA creation behavior unverified (D-04). |
| 3 | Payment state machine/idempotency | Kiro | Implemented (migration `20261212000000_payments_phase3.sql`), not applied to hosted Supabase | SQL transition map and guards, CAS transitions, `claim_idempotency`, unique signature, atomic `settle_payment`. 21 DB tests and 30 service tests on PGlite. |
| 3 | Independent RPC verification | Kiro | Implemented, tested with fixtures, live RPC unverified | Finalized commitment only, amounts from on-chain balances. Reconcile endpoint and stale sweep route. No built in scheduler. |
| 3 | Phantom and Solflare Mainnet proof | Kiro + user | Blocked on user | Not performed. No Jupiter key, RPC provider or funded wallet. Procedure in HANDOFF.md. Phase 3 gate is NOT met. |
| 4 | Username payments and requests | Kiro | Not started | |
| 4 | Receive QR and payment links | Kiro | Not started | |
| 4 | Merchant profiles and invoices | Kiro | Not started | |
| 4 | Guest invoice checkout | Kiro | Not started | |
| 4 | Underpaid/overpaid/concurrency rules | Kiro | Not started | |
| 5 | Full and partial refunds | Kiro | Not started | |
| 5 | Landing page and mockups | Kiro | Not started | |
| 5 | Operational hardening | Kiro | Not started | |
| 6 | Independent security/payment review | Antigravity | Not started | |
| 7 | UI redesign and responsive polish | Codex | Not started | |
| 8 | Final regression and release | Kiro + Antigravity | Not started | |
