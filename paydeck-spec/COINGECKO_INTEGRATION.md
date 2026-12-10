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

## Official resources

- API documentation: https://docs.coingecko.com/
- Onchain API documentation: https://docs.coingecko.com/reference/onchain-simple-price
- AI integration overview: https://docs.coingecko.com/ai-integration
- MCP server: https://docs.coingecko.com/ai-integration/mcp-server
- Docs MCP: https://docs.coingecko.com/ai-integration/docs-mcp
- Agent Skill: https://docs.coingecko.com/ai-integration/agent-skill

Verify exact endpoints, parameters, plan availability, and terms against current official documentation and the user's actual plan before implementation.
