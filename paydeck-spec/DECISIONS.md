# Architecture Decision Record

This document records approved decisions and gates that remain to be verified.

## Approved decisions

| Area | Decision |
|---|---|
| Product name | Paydeck |
| Product | Universal non-custodial Solana payments |
| Network | Solana Mainnet |
| Wallet custody | External wallets only; no app custody |
| Account model | One account with Personal or Merchant type |
| Wallet count | One verified wallet per account |
| Settlement asset | USDC |
| Settlement destination | Connected recipient wallet |
| Market data | CoinGecko exclusively |
| Swap execution | Jupiter Swap API V2 `/order` + `/execute` |
| On-chain verification | Solana RPC, independently in backend |
| Custom program | None |
| Solana Pay | Excluded from v1 |
| Username | Unique identity mapped server-side to verified wallet |
| Fiat denominations | NGN, USD, EUR |
| Invoices | One successful transaction per invoice |
| Partial invoice payments | Not supported |
| Underpayment | Record Underpaid; no top-up; funds remain received |
| Overpayment | Accepted; full output delivered to merchant |
| Refunds | Separate merchant-initiated full or partial USDC transaction |
| Guest checkout | Merchant invoices only |
| Authentication | Email/password, username/password, SIWS |
| Database/auth | Supabase Auth + PostgreSQL + RLS |
| Email | Gmail SMTP through Supabase custom SMTP |
| Hosting | Vercel for hackathon |
| UI stack | Next.js, React, TypeScript, Tailwind, Lucide |
| UI brand | Charcoal/zinc/cyber lime/sky cyan/white/warm gray |
| Wallets | Phantom and Solflare mandatory; Jupiter Wallet, Backpack, Trust Wallet targets |
| Coinbase Wallet | Removed from target list |
| Token-2022 | Extension detection and compatibility verification |
| Agent workflow | Kiro build; Antigravity verify/fix; Codex UI polish; Kiro + Antigravity final regression |

## Decisions requiring implementation-time verification

These are explicit gates, not permission to guess.

### D-01 — CoinGecko API access
**Status (2026-12-10): unverified.** No API key exists. The keyless CoinGecko MCP returned a `simple/price` result for `usd-coin` in usd, ngn and eur, which suggests those vs_currencies work on that path, but plan, onchain endpoint access, rate limits and cache rules are not verified. Needs the user's key (Phase 2 gate).

**Phase 2 update (2026-12-10): still unverified, needs the user.** Endpoints were read from the public docs (`https://docs.coingecko.com/demo/reference/endpoint-overview.md` and `https://docs.coingecko.com/reference/endpoint-overview.md`, fetched 2026-12-10). The Demo (free) overview lists these under Onchain: Top Pools by Token Address, Top Pools by Network, Token Price by Token Addresses, Token Data, Token Info. `/exchange_rates` is listed for Demo. The keyless skill notes say `/onchain` needs a key (keyless returns 401). The Phase 1 note about an Analyst+ badge on the "Onchain Price overview" page conflicts with the Demo endpoint overview, so it must be confirmed with a real key. No call was made with a key. Cache and update cadence text did not render in the fetched pages, so cache TTLs in code are conservative choices (list 2 minutes, mint inspection 5 minutes, payment time checks always refetch), not documented cadences. Demo rate limit per docs: 100 calls/min. Required: user's key, `COINGECKO_API_BASE_URL` (`https://api.coingecko.com/api/v3` for Demo, `https://pro-api.coingecko.com/api/v3` for paid) and one live smoke test per endpoint.

Verify the user's actual plan, API key type, supported endpoints, rate limits, cache rules, and whether required Solana on-chain endpoints and fiat currencies are available without a paid upgrade. If an endpoint is unavailable, stop and present options. Do not substitute Jupiter or RPC market data.

### D-02 — Solana RPC provider
Select a provider only after confirming a genuinely usable free tier with no card requirement. Record rate limits, transaction-history availability, commitment support, and reliability. Configure primary and fallback if both are acceptable. Public RPC may be used for development testing but not assumed suitable for deployment.

### D-03 — Wallet library compatibility
Choose the current maintained Solana Kit/Wallet Standard integration after verifying current official documentation and support for the five target wallets. Test desktop and mobile separately. Phantom and Solflare are release-blocking mandatory wallets.

### D-04 — Jupiter receiver flow
Verify the current `/order` request/response and `/execute` schemas. Confirm `receiver` behavior and associated token account handling with current official docs and a low-value Mainnet transaction. Do not assume an untested field or flow.

**Status (2026-12-10): docs verified, Mainnet transaction pending.** Schemas and `receiver` semantics were read from the official Jupiter docs (URLs and conflicts in HANDOFF.md, Phase 3). The low-value Mainnet transaction was not performed because no key, RPC or funded wallet exists. Open: per-router ATA creation (JupiterZ error code 2 suggests it may not create one), co-signed transaction signing with Phantom and Solflare, keyless taker orders. Approval owner: user.

### D-05 — USDC mint
**Status (2026-12-10): verified.** Mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` is listed for Solana on Circle's official USDC contract address page (https://developers.circle.com/stablecoins/usdc-contract-addresses). A Solana mainnet `getAccountInfo` call (jsonParsed) on the public RPC returned owner `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (the classic SPL Token program, not Token-2022), `decimals` 6, type `mint`. Both values are set in `.env.example`. Mint and program are public, not secrets. Approval owner: user (confirm).

Original requirement: use the canonical Solana Mainnet USDC mint from an authoritative source and configure it explicitly. Do not accept a symbol-only match. Verify token program and mint address.

### D-06 — Minimum acceptable invoice settlement
Product rule is that the received USDC output must meet the invoice's configured minimum acceptable settlement amount. Define the default tolerance and rounding policy before launch. Do not silently invent a settlement tolerance. Store the invoice's settlement target and minimum in integer base units.

### D-07 — CoinGecko data-to-fiat calculation
**Phase 2 (2026-12-10):** implemented with `GET /exchange_rates` (BTC-to-currency, listed for Demo and paid). USD to X rate is `value[x] / value[usd]` with exact bigint math, all three must have `type: fiat`. The endpoint documents no source timestamp, so the conversion timestamp is our `fetchedAt`; rates older than 5 minutes are refused and a failed refresh serves cache only while at most 5 minutes old. On-chain values are USD, converted with these rates. Live verification pending a key.

Document which supported CoinGecko endpoints and currency conversion rates are used for NGN, USD, and EUR. Validate timestamps and stale-data behavior. Do not assume every endpoint supports all currencies directly.

### D-08 — Background reconciliation
Select a no-cost scheduling/reconciliation mechanism compatible with deployment limits. If no reliable scheduled execution is available, implement a safe user-triggered/server-triggered reconciliation fallback and document the operational limitation.

### D-09 — Gmail SMTP
Verify sending limits and test verification and reset emails. Do not expose SMTP credentials to the browser.

### D-10 — Production terms
Confirm the intended use is permitted under the chosen Vercel and Supabase plan terms. The initial deployment is a hackathon target, not a claim of unrestricted commercial production suitability.

## Decision process

For every unresolved item, document:
- evidence and official source,
- date checked,
- options considered,
- cost/card requirements,
- technical and product impact,
- recommended option,
- approval owner,
- final decision.
