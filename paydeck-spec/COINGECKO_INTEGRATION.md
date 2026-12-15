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
- CoinGecko is the only source of token identity (symbol, name, logo), price, liquidity, volume and valuation. Jupiter never supplies discovery, price or metadata (`tests/unit/provider-boundaries.test.ts` scans `src`). Solana RPC supplies token accounts, balances, decimals, frozen state, mint program and extensions, transaction verification and rent. It never supplies market data. Native SOL is the wallet lamport balance from RPC `getBalance`. Its identity, logo and price come from CoinGecko through the wrapped SOL mint record, like any other token.
- There is no token discovery list (the earlier "top pools" list was removed). Tokens come from the wallet (RPC) and are then identified and valued by CoinGecko per mint (Top Pools by Token Address with `include=base_token,quote_token`). A token with no CoinGecko pool is "not indexed" and is neither listed nor selectable.
- Valuation is reliable only when the mapping is unambiguous, the selected pool price is positive and not malformed, CoinGecko decimals agree with the chain, the data is not stale (> 5 min) and a usable USD to preferred currency rate exists (`/exchange_rates`, existing D-07 conversion, currencies NGN, USD, EUR). Fiat value = spendable x USD price x rate, exact bigint arithmetic. Zero or missing values exclude the token. Nothing is estimated or defaulted.
- Logos use the `image_url` CoinGecko returns for the token, accepted only for https hosts `coin-images.coingecko.com`, `assets.coingecko.com` and `assets.geckoterminal.com` (same list in the CSP `img-src`). Otherwise a letter placeholder is shown. The literal `missing.png` placeholder is treated as no logo. The default USDC pill logo is read server side from the USDC mint snapshot (pools endpoint, cached), so it shows even when the wallet holds no USDC. The browser falls back to the letter if an image fails to load.
- Thresholds live in `src/lib/market/config.ts` only: liquidity 50,000 USD, 24h volume 10,000 USD, impact warn 0.5%, reject above 1%, fresh 2 min, usable 5 min.
- Freshness at payment time: age <= 2 min use; 2 to 5 min refresh before payment; above 5 min refresh and disable if reliable data cannot be obtained. `checkEligibility` always refetches; if CoinGecko is unreachable only data still within 2 min may stand in, otherwise the token is `MARKET_UNAVAILABLE`.
- Not verified live: the `image_url` field on included token objects of the pools response (taken from the documented response shape; absent values simply show no logo). No CoinGecko key was available.

## Token name and symbol search (D-34, 2027-01-05)
- **Endpoint:** `GET /onchain/search/pools?query=<text>&network=solana&include=base_token,quote_token&page=1` (Search Pools & Tokens). Doc: https://docs.coingecko.com/reference/search-pools (fetched 2027-01-05). It searches by pool address, token name, token symbol or token contract address, returns up to 20 pools per page, and `included` carries token objects with `address`, `name`, `symbol`, `decimals`, `image_url`, `coingecko_coin_id`. Pagination beyond 10 pages needs the Analyst plan; only page 1 is requested. Unverified token market cap can be null, which is not used.
- **Why this one:** it is the only documented endpoint that searches Solana tokens by name or symbol and returns mints with liquidity (`reserve_in_usd`) and 24h volume in one call. `/search` and `/coins/list?include_platform=true` identify coins, not Solana pools with liquidity, and the coin list is a large payload that would need local caching.
- **Mapping:** token ids are `solana_<mint>`. A token is kept only when its `address` equals the mint in its id and its name or symbol contains the query (case insensitive), so the quote side of a pool (USDC, SOL) is dropped unless it matches. Liquidity and volume come from the deepest pool containing the token. Candidates rank exact symbol, then liquidity, then volume, then mint. Up to 20 candidates are priced, 10 rows are returned.
- **Pricing and identity:** candidates are priced with the existing batched endpoints (`token_price`, `tokens/multi`). A token with no pool, ambiguous mapping or no positive price is not shown. Thresholds (liquidity 50,000 USD, volume 10,000 USD) are applied from the search pool data and shown as inactive reasons.
- **Cost and limits:** one search call per request, plus the existing batch price calls (one price call, one identity call). Credit cost per call and the plan rate limit are NOT verified; the docs describe paid plan limits as plan dependent (https://docs.coingecko.com/docs/common-errors-rate-limit). Every request counts toward the limit, including errors. The app bounds use with a 350 ms debounce, a two character minimum, aborted stale requests, and per user and per address rate limits.
- **Not verified live:** no CoinGecko credentials were available in the sandbox. The response shape follows the documented OpenAPI example, and behavior with a real Pro key (result quality, credit use, rate limit headers) is unverified.

## Attribution and token page links (2027-01-09)
- Search result rows (not the wallet holdings list) link to the token's page. With a valid CoinGecko coin id (`^[a-z0-9]+(-[a-z0-9]+)*$`) the link is `https://www.coingecko.com/en/coins/<id>`. Otherwise, for a valid base58 Solana mint, it is `https://www.geckoterminal.com/solana/tokens/<mint>`. Both carry `?utm_source=paydeck&utm_medium=referral`. Builder: `tokenPageLink` in `src/lib/market/token-links.ts`.
- The GeckoTerminal URL pattern could not be confirmed from the site (403 from the sandbox). The Wayback Machine lists `geckoterminal.com/solana/tokens/<mint>` URLs and returned a redirect (307), not a 404, for the BONK mint. Re-check in a browser.
- Logos are the unmodified official symbols from the CoinGecko brand kit (https://brand.coingecko.com/resources/brand-kit), served from `/brand/` (see `public/brand/README.md`). Attribution is kept minimal and implies no partnership or endorsement (https://brand.coingecko.com/resources/attribution-guide). Logos are never hotlinked.

## Portfolio batch pricing (decision 5)

The wallet portfolio prices tokens in batches, not one request per mint:

- `GET /onchain/simple/networks/solana/token_price/{addresses}` with `include_total_reserve_in_usd=true` and `include_24hr_price_change=true`: the 24 hour price change in percent comes back in the same call as `data.attributes.h24_price_change_percentage` (an object keyed by address, signed decimal text such as "-1.8867250098940773", [docs](https://docs.coingecko.com/reference/onchain-simple-price) checked 2026-12-14). No extra call. It is the only source of the Tokens page change figures. An address missing from that object has no change and shows none. If CoinGecko refuses the request carrying `include_24hr_price_change` (400, 404, 422 or an unparsable body), the client repeats it without that parameter, so the change is optional and never hides a token. If every price request is refused and none is answered, the portfolio load fails (pricing error) instead of listing nothing. Up to 100 addresses per call ([docs](https://docs.coingecko.com/reference/onchain-simple-price), Analyst plan or above).
- `GET /onchain/networks/solana/tokens/multi/{addresses}`: identity (symbol, name, decimals, image, `coingecko_coin_id`) for up to 50 addresses per call ([docs](https://docs.coingecko.com/reference/tokens-data-contract-addresses)). Called only for mints that have a positive price.
- At most 300 mints are priced per load (3 price calls plus up to 6 identity calls). Tokens are ranked by fiat value, the top 50 are shown and the rest sit behind "show more". Mint address search is per mint and still finds any token. There is no shared price cache. Eligibility is still checked per payment with the pools endpoint.
- Not verified without a key: response shapes against live data, and how CoinGecko counts credits for a multi address call.

### Unknown and refused tokens (fix-tokens-new-account, 2026-12-13)
- An empty wallet (no token accounts, 0 lamports) returns an empty portfolio with no CoinGecko call. The client never calls a multi address endpoint with an empty list.
- The docs (checked 2026-12-13) say addresses not found in GeckoTerminal are ignored by `token_price`. A 400, 404 or 422 answer, or a 200 body that does not parse, is treated as "this request was refused" (`CoinGeckoError` code `rejected` or `malformed`), not an outage. The chunk is split in halves and retried until the refused address is isolated, and that address is treated as unknown (not listed). The same applies to `tokens/multi`. Before this change one such answer marked every mint in the chunk as failed, and a wallet whose only holdings were in that chunk got `coingecko_unavailable`.
- Schema tolerance: `token_prices` and `total_reserve_in_usd` may be missing or null, and entries that are not strings (for example `null` for an unknown address) are dropped. A `tokens/multi` response may omit entries or identity fields; a priced token without image, name or symbol is still listed with a letter logo.
- Only a timeout, network error, 5xx, 401, 403 (plan), or 429 (after the bounded retries) makes a chunk failed. When every holding is in a failed chunk the route answers 503 `market_unavailable` with `source: "market"`.
- Default USDC pill logo: `usdcLogoUrl` tries the cached pools snapshot of the USDC mint, then `tokens/multi` for that mint, and caches the result in process (6 hours for a URL, 1 minute for a miss). It does not depend on the wallet. Only CoinGecko image hosts are accepted. With nothing available the pill keeps the letter.
- Not verified against live CoinGecko: the actual status code CoinGecko returns for an invalid or unindexed Solana address, or for more addresses than the key's plan allows.

## Direct fiat prices (D-51, 2027-01-20)
- `GET /simple/token_price/solana` (client method `fiatTokenPrices`, endpoint template `/simple/token_price/{platform_id}`) with `contract_addresses`, `vs_currencies=ngn,eur`, `include_last_updated_at=true`, `precision=full`. [Docs](https://docs.coingecko.com/reference/simple-token-price): up to 515 addresses per request (we send at most 100), global average price across exchanges. NGN and EUR are in `/simple/supported_vs_currencies` ([fiat support list](https://docs.coingecko.com/docs/fiat-currencies-support)).
- Used for display only: token price text, holding value and search rows in NGN and EUR. The result is kept on the snapshot (`fiatPrices`, `fiatFetchedAt`, so `fetched_at` is ours and the cache age is `now - fiatFetchedAt`). Direct prices older than 5 minutes are not used. `src/lib/market/fx.ts` `tokenPriceIn` picks direct or converted.
- Fallback per token: onchain USD price times `/exchange_rates` (D-07), both CoinGecko. Failure of this call never fails a load and never hides a token. A 400 or 404 is not split and retried. The keyless tier accepts one address per call, so every multi address call there falls back.
- Response numbers are JSON numbers, converted to exact decimal text without exponents. Non-positive or non-numeric values are dropped.
- Only tokens CoinGecko lists as a coin are answered. Tokens known only to the onchain data fall back.
- Not used for: USD, payment amounts, quotes, settlement, eligibility, received amounts and invoice estimates (see D-51).
- Not verified with the project's key: plan address limit, rate limit, credit cost, cache cadence.

## Preferred currency (D-23)
Fiat conversion uses the account's preferred currency (NGN, USD or EUR). The USDC to fiat rate and the token USD prices are converted by `src/server/market/rates.ts` and the pure `src/lib/account/currency-display.ts`. Values are estimates and labelled as such. The portfolio batching limits above apply per load (top 50 shown, 300 mint ceiling, no cache). Not verified without a CoinGecko key.

## Attribution
Follows the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide). Paydeck uses the on-chain endpoints for prices, logos and liquidity, `/simple/token_price` for direct NGN and EUR token prices, and `/exchange_rates` for the remaining fiat conversion. The guide lists "Powered by CoinGecko API" for both price data and on-chain data, so one line covers both: the official CoinGecko logo (`public/brand/coingecko.svg`, unmodified, 16px, decorative) and the text "Powered by CoinGecko API", linked to `https://www.coingecko.com/en/api/?utm_source=paydeck&utm_medium=referral`. The component is `src/components/data-attribution.tsx`. No wording implies a partnership or endorsement.

It appears once per page, near the data, except the landing page: landing page (in the hero and in the footer, the only page with two), Home (under Tokens), Tokens, Activity (when it has rows), Sales (under the stat cards), the Pay token picker, Transaction details (only when the "About" estimate shows), and the shareable receipt page. The receipt PNG and PDF carry the text only, in small print, when a token logo is drawn. Pages with no CoinGecko data (login, signup, settings, receive) have none. The per-row logo links on search results (`TokenPageLink`) are separate and stay.
