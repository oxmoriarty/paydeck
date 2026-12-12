# CoinGecko Market Data Integration

## Exclusive market-data authority

CoinGecko is the only source for:
- token discovery,
- token/asset identity mapping,
- price data,
- liquidity,
- trading volume,
- historical market data,
- on-chain token/pool market data,
- market intelligence used for eligibility.

Do not use Jupiter or Solana RPC as fallback market-data providers. If required CoinGecko data is unavailable, stale, or not included in the user's API plan, disable the affected token/feature and show a clear state.

## Server-side integration

- Call official CoinGecko API endpoints from server-side code.
- Keep API keys server-side.
- Use a dedicated typed adapter with request/response validation.
- Add caching based on each endpoint's documented update cadence and plan limits.
- Respect rate limits and retry-after behavior.
- Apply bounded retries with jitter; do not retry indefinitely.
- Track `fetched_at`, source timestamp if provided, endpoint, and cache age.
- Do not assume every endpoint supports NGN, USD, and EUR.
- For endpoints returning USD-only on-chain values, use CoinGecko fiat conversion data if available and document the conversion timestamp.
- Do not fabricate missing values or infer liquidity from volume.

## Eligibility thresholds

A token must pass all required checks:
- Solana mint address matches a CoinGecko asset/token record.
- Price is reliable and fresh.
- Relevant pool liquidity ≥ USD 50,000.
- 24-hour trading volume ≥ USD 10,000.
- Jupiter can construct an executable route to the configured USDC mint.
- Price impact is preferably ≤ 0.5%; warn if > 0.5% and ≤ 1%; reject if > 1%.
- Token-2022 extension profile is compatible.

Thresholds are applied to the relevant pool/market context, not blindly to an aggregate unrelated pool. Where CoinGecko provides multiple pools, define a deterministic selection/aggregation rule and document it before release.

## Price freshness policy

- 0–2 minutes: fresh.
- More than 2 and up to 5 minutes: usable, refresh when possible.
- More than 5 minutes: refresh before payment; if fresh data cannot be obtained, disable the affected token.

Endpoint-specific caching must respect official CoinGecko requirements. Do not force a single cache TTL across endpoints.

## Amount-aware eligibility

A token may pass for a small payment and fail for a larger one. Re-evaluate route, liquidity context, and price impact using the actual intended payment size immediately before order construction. Do not cache a pass/fail result as permanently valid.

## Price impact and execution deviation

- Prefer a reliable route-provided price-impact field only after verifying its semantics.
- Separately compare expected value from CoinGecko with execution output to detect material deviation.
- Do not label raw market-price deviation as pure price impact unless the calculation isolates price impact.
- Define and test the calculation, precision, reference timestamp, and thresholds.
- Reject execution estimates that exceed the approved >1% impact boundary.

## Data quality and failures

Disable a token if:
- mint mapping is ambiguous,
- price is missing or stale,
- liquidity or volume is below threshold,
- data is malformed,
- CoinGecko API is unavailable and no sufficiently fresh cached record exists,
- route is not executable,
- extension is unsupported,
- impact exceeds maximum.

User-facing reason should be concise and understandable. Internal logs should include diagnostic codes without secrets.

## Implemented design (Phase 2 addendum, 2026-12-10)

- Endpoints: `/onchain/networks/solana/tokens/{mint}/pools` (per token), `/onchain/networks/solana/pools` (discovery), `/exchange_rates` (fiat). Included `base_token` and `quote_token` carry `coingecko_coin_id`, `decimals`, `symbol`.
- Mint mapping: the included token for `solana_{mint}` must have an exact address match and one non-empty `coingecko_coin_id`. Missing is `MAPPING_MISSING`, conflicting is `MAPPING_AMBIGUOUS`.
- Pool selection rule: consider only pools containing the mint as base or quote token, pick the highest `reserve_in_usd`, tie-break on smaller pool address. Liquidity and 24h volume come from that one pool. Price is that pool's USD price for the mint. No summing across pools.
- Freshness uses our fetch time, because the pool endpoints document no source timestamp. A "last trade age" rule is not defined by the spec and is not applied.
- Discovery is the first page of top Solana pools. The list screens on pool data and mint inspection only. `POST /api/tokens/eligibility` refetches both at the payment amount. Until Jupiter is integrated (Phase 3), a pass is `pending_route`.
- Price impact: expects a route-provided percent. Negative or non-numeric values are `IMPACT_UNKNOWN` until Phase 3 verifies Jupiter semantics.

## Official resources

- API documentation: https://docs.coingecko.com/
- Onchain API documentation: https://docs.coingecko.com/reference/onchain-simple-price
- AI integration overview: https://docs.coingecko.com/ai-integration
- MCP server: https://docs.coingecko.com/ai-integration/mcp-server
- Docs MCP: https://docs.coingecko.com/ai-integration/docs-mcp
- Agent Skill: https://docs.coingecko.com/ai-integration/agent-skill

Verify exact endpoints, parameters, plan availability, and terms against current official documentation and the user's actual plan before implementation.

## Portfolio, mint search and provider boundaries (checkpoint 3, 2026-12-29)
- CoinGecko is the only source of token identity (symbol, name, logo), price, liquidity, volume and valuation. Jupiter never supplies discovery, price or metadata (`tests/unit/provider-boundaries.test.ts` scans `src`). Solana RPC supplies token accounts, balances, decimals, frozen state, mint program and extensions, transaction verification and rent. It never supplies market data.
- There is no token discovery list (the earlier "top pools" list was removed). Tokens come from the wallet (RPC) and are then identified and valued by CoinGecko per mint (Top Pools by Token Address with `include=base_token,quote_token`). A token with no CoinGecko pool is "not indexed" and is neither listed nor selectable.
- Valuation is reliable only when the mapping is unambiguous, the selected pool price is positive and not malformed, CoinGecko decimals agree with the chain, the data is not stale (> 5 min) and a usable USD to preferred currency rate exists (`/exchange_rates`, existing D-07 conversion, currencies NGN, USD, EUR). Fiat value = spendable x USD price x rate, exact bigint arithmetic. Zero or missing values exclude the token. Nothing is estimated or defaulted.
- Logos use the `image_url` CoinGecko returns for the token, accepted only for https hosts `coin-images.coingecko.com`, `assets.coingecko.com` and `assets.geckoterminal.com` (same list in the CSP `img-src`). Otherwise a letter placeholder is shown.
- Thresholds live in `src/lib/market/config.ts` only: liquidity 50,000 USD, 24h volume 10,000 USD, impact warn 0.5%, reject above 1%, fresh 2 min, usable 5 min.
- Freshness at payment time: age <= 2 min use; 2 to 5 min refresh before payment; above 5 min refresh and disable if reliable data cannot be obtained. `checkEligibility` always refetches; if CoinGecko is unreachable only data still within 2 min may stand in, otherwise the token is `MARKET_UNAVAILABLE`.
- Not verified live: the `image_url` field on included token objects of the pools response (taken from the documented response shape; absent values simply show no logo). No CoinGecko key was available.

## Portfolio batch pricing (decision 5)

The wallet portfolio prices tokens in batches, not one request per mint:

- `GET /onchain/simple/networks/solana/token_price/{addresses}` with `include_total_reserve_in_usd=true`: up to 100 addresses per call ([docs](https://docs.coingecko.com/reference/onchain-simple-price), Analyst plan or above).
- `GET /onchain/networks/solana/tokens/multi/{addresses}`: identity (symbol, name, decimals, image, `coingecko_coin_id`) for up to 50 addresses per call ([docs](https://docs.coingecko.com/reference/tokens-data-contract-addresses)). Called only for mints that have a positive price.
- At most 300 mints are priced per load (3 price calls plus up to 6 identity calls). Tokens are ranked by fiat value, the top 50 are shown and the rest sit behind "show more". Mint address search is per mint and still finds any token. There is no shared price cache. Eligibility is still checked per payment with the pools endpoint.
- Not verified without a key: response shapes against live data, and how CoinGecko counts credits for a multi address call.

## Preferred currency (D-23)
Fiat conversion uses the account's preferred currency (NGN, USD or EUR). The USDC to fiat rate and the token USD prices are converted by `src/server/market/rates.ts` and the pure `src/lib/account/currency-display.ts`. Values are estimates and labelled as such. The portfolio batching limits above apply per load (top 50 shown, 300 mint ceiling, no cache). Not verified without a CoinGecko key.
