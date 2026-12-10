# Agent Handoff and Evidence Log


## Product identity

The application name is **Paydeck**. All agents must use this name consistently and preserve the approved brand and product requirements in the specification.

## Current project state

- This bundle is the approved specification baseline.
- No application repository, credentials, API plan, RPC provider, or live integration is assumed to exist.
- All implementation tasks begin as Not started in `TASKS.md`.
- Do not claim a provider integration or wallet flow has passed until evidence is recorded here.

## Current unresolved gates

See `DECISIONS.md` D-01 through D-10. The most important are:
- CoinGecko actual plan and endpoint availability.
- Free no-card Solana RPC provider.
- Current Jupiter receiver/execute schema and Mainnet proof.
- Default invoice settlement tolerance and rounding policy.
- Wallet compatibility tests.
- Reconciliation scheduling under free-tier constraints.

## Agent handoff template

For each handoff, record:

### Agent and stage
- Agent:
- Stage:
- Date/time (UTC):
- Branch and commit:
- Repository:

### Completed
- Tasks:
- Files changed:
- Tests run:
- Test results:

### Provider/tooling evidence
- CoinGecko MCP:
- CoinGecko Docs MCP:
- CoinGecko Agent Skill:
- CoinGecko API plan/endpoints:
- Jupiter API:
- RPC provider:
- Wallets/devices tested:

### Issues and risks
- Open blockers:
- Security findings:
- Known limitations:
- Decisions required:

### Kiro, Phase 2 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 2. Branch `build-paydeck`, local commit, not pushed.

**Completed:** CoinGecko adapter, caching and freshness, token discovery and mint mapping, eligibility rules, Token-2022 inspection, NGN/USD/EUR conversion (D-07), `GET /api/tokens`, `POST /api/tokens/eligibility`, token selector at `/app/tokens`.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (115 tests), `npm run build`. All passed. Market tests use fixtures in `tests/fixtures/market.ts`, labelled as hand written from documented shapes, not real data.

**Provider and tooling evidence**
- Official docs fetched directly from `docs.coingecko.com` (`.md` pages, endpoint overviews for Demo and paid, endpoint pages for top pools by token, top pools by network, onchain simple price, token data, token info, exchange rates, errors and rate limits) on 2026-12-10. Native MCP tools were not available in this session. `.kiro/skills/coingecko/SKILL.md` was read and followed (docs only from `docs.coingecko.com`, key only in headers to `api.coingecko.com` or `pro-api.coingecko.com`).
- No CoinGecko call was made with a key. No live CoinGecko or RPC call was made by the Phase 2 code. D-01 stays unverified.

**Gate status:** "actual plan access documented" is NOT met. It needs the user's key.

**Issues and risks**
- Cache cadences were not readable in the fetched docs. TTLs are conservative choices, see D-01.
- Free-plan limits: 30 addresses per onchain price call and 100 calls per minute (Demo). A list view costs 1 CoinGecko call and 1 RPC call per 2 minutes. Each eligibility check costs 1 CoinGecko call and 1 RPC call.
- First page of top Solana pools is a thin discovery set and includes pool tokens that will mostly be rejected. Product may want a curated allowlist on top of CoinGecko checks. Not in spec.
- Mint inspection uses RPC `jsonParsed` output (`getMultipleAccounts`, finalized) instead of a Solana SDK. Policy says "maintained library". Re-check when D-03 picks the SDK. RPC URL is required (`SOLANA_RPC_URL`), D-02 open.
- Cache is per serverless instance memory. Fine for correctness (payment checks always refetch), weaker for rate limits. Consider shared caching later.
- Snapshot rows are written only from the eligibility endpoint and only when price, liquidity and volume are all present.
- Spec gaps: no rule for last-trade age, no rule for which Solana tokens to discover, no defined cadence, `/api/tokens/eligibility` contract fields are not specified beyond "mint and intended amount".

**User needed steps:** provide `COINGECKO_API_KEY` and `COINGECKO_API_BASE_URL`, set `SOLANA_RPC_URL`, run one live smoke test of `/api/tokens`.

### Next checkpoint
- Exact next task:
- Preconditions:
- Expected tests:
- Stop conditions:

## Mainnet evidence record

For each controlled test, record:
- date/time,
- wallet type and version (no private data),
- input mint,
- input amount,
- expected USDC recipient,
- output amount,
- transaction signature,
- finalized status,
- backend verification result,
- invoice state,
- ATA creation/rent behavior,
- issues.

Do not include seed phrases, private keys, SMTP credentials, API keys, session tokens, or unnecessary personal information.

## Change coordination

- Before starting, inspect current branch and commits.
- Commit locally after each successful task.
- Stop on failure.
- Push to `main` only after phase-wide verification.
- Record commit hashes and verification evidence.
- If another agent has changed the same area, reconcile before editing.

## Handoff log

### Kiro, Phase 0 and Phase 1 (2026-12-10 UTC)

- Agent: Kiro (implementation sub-agent). Stage: Phase 0 and Phase 1.
- Branch: `build-paydeck`. Repository: oxmoriarty/paydeck. Commit hash: see `git log` (local commit, not pushed).

**Completed:** repository scaffold, Supabase migration with RLS, email/password and username auth, SIWS challenge and verify, five step onboarding, audit events, rate limiting, tests.

**Tests run:** `npm run typecheck`, `npm run lint`, `npm test` (69 tests: RLS, DB functions, SIWS, rate limit, schemas, username), `npm run build`. All passed.

**Provider and tooling evidence**
- CoinGecko MCP (`https://mcp.api.coingecko.com/mcp`, configured in `.kiro/settings/mcp.json`): reachable on 2026-12-10. `initialize` returned server `coingecko_coingecko_typescript_api` 8.3.1 with tools `search_docs` and `execute`. A live `execute` call `client.simple.price.get({ids:"usd-coin", vs_currencies:"usd,ngn,eur"})` returned usd 0.999823, ngn 1365.01, eur 0.920074. Limitation: Kiro native MCP tool calls were not available in this sub-agent session, so calls were made as direct JSON-RPC (Streamable HTTP) to the same server. No API key was used.
- CoinGecko Docs MCP (`https://docs.coingecko.com/mcp`): reachable. Tool `search_coingecko_api` returned the Onchain Price reference page (https://docs.coingecko.com/reference/onchain-price-overview), which carries a plan badge (Analyst+ and above for that endpoint family per the page header). Plan access for each endpoint must be read again before Phase 2.
- CoinGecko Agent Skill: present at `.kiro/skills/coingecko/SKILL.md` (read, front matter and guidance only). It tells agents to read live docs for every request.
- CoinGecko API plan and endpoints: unverified. No key. Gate D-01.
- Jupiter API: not touched (Phase 3).
- RPC provider: none selected (D-02). The public mainnet RPC was used once for the USDC mint check.
- Wallets and devices tested: none. Wallet Standard code paths are written but untested against Phantom or Solflare.
- USDC mint and program: verified, see DECISIONS.md D-05.

**Issues and risks**
- No Supabase project exists, so Auth, SMTP, and the session cookie flows are untested live. RLS and SQL functions were tested on PGlite with a shim for `auth.users` and `auth.uid()`. Re-run the same migration and equivalent checks on a real Supabase project before release.
- Wallet login creates a session by `admin.generateLink({type:"magiclink"})` then server side `verifyOtp` with the hashed token. This is unverified against a live project. Check it first once Supabase is available.
- `username-login` runs a dummy sign in for unknown usernames to match timing. This spends Supabase Auth rate limit and should be reviewed.
- Rate limit store is Postgres backed (`consume_rate_limit`). The in memory store is used only when `NODE_ENV` is not production and no service role key is set.
- `wallet-link` (wallet replacement) is not implemented. It returns 501 from both wallet routes.
- Payment statuses, invoice statuses, and the payment state transition map are not defined in the spec and are plain text columns. Defined in Phase 3 and 4.
- CSP allows inline scripts (Next.js inline bootstrap). Tighten with nonces during hardening.

**Decisions required from the user:** D-01 (CoinGecko key and plan), D-02 (RPC provider), D-06 (invoice tolerance), D-09 (Gmail SMTP), D-10.

**User needed steps before live use**
1. Create a Supabase project, apply `supabase/migrations/*.sql`, set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN`, `SIWS_URI`, `RATE_LIMIT_SECRET` (at least 16 random characters) in `.env.local` and Vercel.
2. In Supabase Auth settings add `<app url>/auth/callback` to the redirect allow list, enable email confirmation, and configure custom SMTP (Gmail).
3. Test signup, verify, login, reset, and wallet link with Phantom and Solflare.
4. Provide a CoinGecko API key to start Phase 2.

### Next checkpoint
- Exact next task: Phase 3, Jupiter `/order` and `/execute` adapters, route check feeding `evaluateEligibility({route})`.
- Preconditions: D-04 verification, Jupiter key, and (for live use) D-01 CoinGecko key confirmed.
- Expected tests: order/execute schemas, receiver flow, state machine, RPC verification.
- Stop conditions: Jupiter receiver flow not verifiable.
