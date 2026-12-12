# Devnet Testing Guide

Purpose: test the direct USDC transfer (a signed in user paying another Paydeck user by username, and the direct USDC invoice payment) with free Solana Devnet tokens, before the CoinGecko and Jupiter features are tested on Mainnet.

Status: the code path and the validation are covered by unit tests. Nothing in this guide has been run against a live Devnet, faucet, wallet or device. Every step that depends on one is marked **Unverified** and must be recorded by the operator.

## Rules that must not be broken

1. **Devnet is never the production deployment.** Run it as a separate Vercel Preview deployment, or a separate Vercel project, with its own environment variables. Never change the Production environment variables to Devnet values. The app refuses `NEXT_PUBLIC_SOLANA_NETWORK=devnet` when `VERCEL_ENV=production` (config check reports a problem and payments stay unavailable), but do not rely on that as the only guard. A separate Vercel project's own Production environment counts as Production for this guard, so use a Preview deployment of that project.
2. **Use a separate Supabase project for Devnet.** Devnet usernames, wallets, invoices and payments would otherwise mix with real data in the same tables. If a separate project is impossible, use a separate database you can discard, never the production one. Apply every migration in order (see `SUPABASE_RUNBOOK.md`) and set the Supabase Auth redirect allow-list to the preview URL.
3. **Never mix networks.** The Devnet network setting, USDC mint, RPC endpoint and wallet network must all be Devnet. A mixed configuration is rejected (see "What the app validates").
4. Devnet tokens have no value. Do not send real funds to a Devnet address, and do not treat a Devnet result as proof of Mainnet behavior.

## Scope: what Devnet mode does

Only USDC to USDC direct transfers. The server already pays USDC directly with no Jupiter and no CoinGecko call (`src/lib/payments/service.ts` `buildDirectOrder`, `src/lib/payments/direct-usdc.ts`). Verification is unchanged and still strict: recipient wallet from the server, mint and token program from configuration, finalized commitment, exact amount rules, duplicate signature protection. No price is read or invented.

One UI change exists for Devnet only. The token list on the Pay page normally shows only tokens that CoinGecko values, so Devnet USDC (not listed on CoinGecko) never appeared and could not be selected. When `NEXT_PUBLIC_SOLANA_NETWORK=devnet`, `/api/tokens` also returns `directUsdc`, the wallet's USDC balance read from RPC, and the selector shows it as "USDC, Devnet test, direct transfer". It has no price. On Mainnet the response and the selector are unchanged.

## Environment values for a Devnet preview

Set these on the Preview environment only.

| Variable | Devnet value | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SOLANA_NETWORK` | `devnet` | Default when unset is `mainnet-beta`. It is inlined at build time, so redeploy after changing it. |
| `SOLANA_USDC_MINT` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | Circle's Solana Devnet USDC. Verified against [Circle USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) on 2026-12-30. |
| `SOLANA_USDC_TOKEN_PROGRAM` | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | Classic SPL Token program. Same as Mainnet. Not independently fetched for Devnet. **Unverified**: confirm the mint's owner on Devnet in Solana Explorer with `?cluster=devnet` before the first payment. |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` or your Devnet provider URL | The public endpoint is rate limited. A provider Devnet URL is steadier. The host must not name mainnet. |
| `SOLANA_RPC_FALLBACK_URL` | optional, a different Devnet URL | Same rule. |
| `NEXT_PUBLIC_APP_URL` | the preview URL, for example `https://paydeck-devnet-git-x.vercel.app` | Exact origin the browser uses. |
| `SIWS_DOMAIN` | the preview host only, for example `paydeck-devnet-git-x.vercel.app` | No scheme or path. |
| `SIWS_URI` | the preview URL | Same origin as `NEXT_PUBLIC_APP_URL`. |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | the **separate** Devnet Supabase project | Never the production project. |
| `RATE_LIMIT_SECRET`, `RECONCILE_SECRET`, `CRON_SECRET` | new random values | Do not reuse production secrets. |
| `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL` | still required by config check | Devnet tokens are not on CoinGecko, so the normal token list stays empty on Devnet. Direct USDC does not need it. |
| `JUPITER_API_KEY`, `JUPITER_API_BASE_URL` | optional | Jupiter is not used by direct USDC. Swaps do not work on Devnet. |

The SIWS "Chain ID" line becomes `devnet`, wallet signing uses chain `solana:devnet`, wallet app deeplinks send `cluster=devnet`, and the admin explorer link adds `?cluster=devnet`, all derived from `NEXT_PUBLIC_SOLANA_NETWORK`.

## What the app validates

`src/lib/solana/network.ts` (`networkProblems`) is used by `npm run config:check` and by the payment configuration at runtime (payments fail closed when it reports a problem).

- `NEXT_PUBLIC_SOLANA_NETWORK` must be `mainnet-beta` (or unset) or `devnet`. Anything else is invalid.
- `mainnet-beta`: `SOLANA_USDC_MINT` must be the canonical Mainnet mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.
- `devnet`: `SOLANA_USDC_MINT` must be the Devnet mint above.
- `SOLANA_USDC_TOKEN_PROGRAM` must be the classic SPL Token program.
- `SOLANA_RPC_URL` and `SOLANA_RPC_FALLBACK_URL`: a host that names devnet or testnet is refused on Mainnet, and a host that names mainnet is refused on Devnet. A custom host that names no cluster cannot be judged, so check it yourself.
- `devnet` with `VERCEL_ENV=production` is refused.

`npm run config:check` prints `ACTIVE NETWORK: ...` on the first line and a `network consistency` row in the Payments group. It never prints values. Run it with the preview's variables (for example `vercel env pull --environment=preview`, then `npm run config:check`) before the first test. It exits 1 when anything is missing or mixed.

## Get free Devnet SOL and Devnet USDC

You need SOL for network fees and, on the first payment to a wallet with no USDC account, account rent that the payer covers. Roughly 0.01 SOL per test wallet is enough. Request 1 to 2 SOL.

- Devnet SOL: [Solana faucet](https://faucet.solana.com/) (web, GitHub sign in raises the limit), or the Solana CLI `solana airdrop 2 <WALLET_ADDRESS> --url devnet`. Source: the faucet page. **Unverified**: no faucet was called from this environment. Airdrops are rate limited and can fail, in which case retry later or use another faucet listed on that page.
- Devnet USDC: [Circle faucet](https://faucet.circle.com/), choose USDC and network "Solana Devnet", paste the wallet address. The page states a limit of one request per asset and network every 2 hours. **Unverified**: not called from this environment.
- The payer wallet needs Devnet USDC. The recipient wallet does not need any (its USDC account is created in the payment and the payer pays that rent).

## Point your wallet at Devnet

- **Phantom** (browser extension and mobile): Settings, Developer Settings, turn on Testnet Mode, then pick Solana Devnet. Source: [Phantom Testnet mode](https://docs.phantom.com/developer-powertools/testnet-mode.md). **Unverified** on a device. Phantom injects its provider only on `https://` pages or localhost, so use the https preview URL.
- **Solflare**: the app sends `cluster=devnet` in the connect deeplink, which Solflare documents as a supported value ([Solflare Connect](https://docs.solflare.com/solflare/technical/deeplinks/provider-methods/connect.md)), so the mobile deeplink flow selects Devnet for the session. The in-wallet network switch for the extension and app is **not documented in the Solflare docs reachable here**, so the exact menu path is **Unverified**. Look for a network or cluster setting in Solflare's settings and select Devnet before connecting.
- Use two separate wallets, one per Paydeck test user. Do not use a wallet that holds real funds.
- A wallet left on Mainnet while the preview is on Devnet will show a Mainnet balance (no Devnet USDC) and the payment will not be possible. That is the correct outcome: nothing is sent.

## Test script A: user to user transfer by username

Setup: two accounts on the Devnet preview, `alice` (payer) and `bob` (recipient), each onboarded with its own Devnet wallet (Wallet A, Wallet B) through the normal signup flow. Wallet A holds at least 2 Devnet USDC and 0.02 SOL.

1. Open the preview URL in the browser with the wallet extension on Devnet. Sign up or sign in as `alice`. Link Wallet A (SIWS message must show `Chain ID: devnet`). Expected: wallet linked.
2. Do the same for `bob` with Wallet B in another browser profile.
3. As `alice`, open Pay (`/app/pay`). Enter `bob`. Expected: the recipient is resolved by the server.
4. The token list shows "USDC, Devnet test, direct transfer" with your Devnet USDC balance. The normal list is empty or shows a "could not be valued" note. That is expected on Devnet. Select the USDC row.
5. Enter `1` as the token amount. The fiat estimate may say rates are unavailable if CoinGecko is unreachable. Ignore it, the token amount field is what is sent.
6. Choose "Get quote with <wallet>". Expected review: recipient gets 1 USDC, network fee in SOL, and either "Not needed (account exists)" or an account rent in SOL paid by you (first payment to `bob`).
7. Choose "Sign and pay". Approve in the wallet. Expected status path: Submitted, Confirming, then "Payment confirmed on Solana. Received 1 USDC" with a receipt link. Confirmation waits for finalized commitment, so allow up to about 30 seconds.
8. Check in [Solana Explorer](https://explorer.solana.com/?cluster=devnet) (cluster Devnet) that the signature shows 1 USDC from Wallet A to Wallet B's USDC account. Check `bob`'s activity page shows the received payment.
9. Negative checks:
   - Amount above the balance: the server rejects with an insufficient balance message and no transaction is built.
   - Wallet connected is not `alice`'s linked wallet: "Connect the wallet linked to your Paydeck account to pay."
   - Reject the signature in the wallet: nothing is submitted and the order can be retried.
   - Switch the wallet to Mainnet and retry: no Devnet USDC balance, nothing sent.

## Test script B: direct USDC invoice payment

1. As `bob`, create an invoice for 1 USDC (or a small amount in another currency, see the note below) on the preview and copy the public link `/i/<reference>`.
2. Guest path: open the link in a private window without signing in. The guest checkout offers a USDC direct payment only. Connect Wallet A (Devnet), choose to pay, sign. Expected: confirmed, invoice becomes Paid after backend verification, receipt is shown.
3. Signed in path: sign in as `alice`, open the same kind of invoice, choose the Devnet USDC row, calculate the amount, sign and pay. Expected: confirmed and the invoice is Paid. Use a second invoice because one invoice is paid by one transaction.
4. Check the signature in Solana Explorer on Devnet and the recipient's USDC account balance.
5. Negative checks: pay the same invoice twice (the second attempt must be refused), and pay an expired invoice.

Note: an invoice denominated in NGN or EUR needs fiat rates from CoinGecko to compute the USDC amount at creation time. If CoinGecko is unreachable it cannot be created. Use a USD invoice for Devnet testing. **Unverified**: the exact invoice creation behavior with no CoinGecko response was not run live.

## Expected behavior with CoinGecko and Jupiter unusable

- The normal token list is empty. The text "No spendable tokens with a current value were found" shows. The Devnet USDC row still shows because it comes from RPC.
- The fiat estimate under the amount field shows "Exchange rates are unavailable. Enter the token amount below." No value is estimated.
- Token search by address says CoinGecko has no market data. That is expected.
- Any non USDC token, and any swap, is unavailable. Jupiter is never called for USDC.

## What Devnet cannot verify

- Swaps and routes. Jupiter serves Mainnet liquidity only. Nothing about Jupiter orders, execute, slippage, price impact or `otherAmountThreshold` is tested here.
- Token eligibility rules (liquidity, volume, pool, price freshness) and the portfolio valuation. They depend on CoinGecko Mainnet data.
- CoinGecko behavior: plans, rate limits, credit cost, batch lookups, FX rates and the preferred currency estimate.
- Real USDC behavior, Mainnet fees and congestion, Mainnet RPC provider limits, and Token-2022 transfer fee tokens.
- Wallet behavior on Mainnet (Phantom and Solflare warnings, simulation, domain reputation). Devnet transactions may be flagged differently by the wallet.
- Rate limiting behind the production proxy.

These remain covered by `MAINNET_ACCEPTANCE.md`.

## After the Devnet test

1. Record the signatures, wallet and date in `HANDOFF.md` under the evidence record, marking each result as tested on Devnet.
2. Delete or pause the Devnet preview and its Supabase project when finished, or keep them clearly named as Devnet.
3. Confirm the Production environment still has the Mainnet USDC mint, a Mainnet RPC and no `devnet` value, and run `npm run config:check` with the production variables. It must print `ACTIVE NETWORK: mainnet-beta (Mainnet)`.
4. Continue with `MAINNET_ACCEPTANCE.md` for CoinGecko and Jupiter on Mainnet.
