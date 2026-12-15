# Paydeck

Paydeck is a non custodial payment app on Solana Mainnet. A payer pays with a token they hold. The recipient gets USDC (or the exact token the payer chose) straight into their own wallet. Paydeck never holds funds or private keys: the payer signs every payment in their own wallet.

**Live demo:** [https://paydeckapp.vercel.app](https://paydeckapp.vercel.app)

A payment is shown as Paid only after the server reads the finalized transaction from Solana and checks the amounts itself. Nothing the browser, the wallet or a provider reports is trusted for that.

> Paydeck runs on **Solana Mainnet** with real funds. Use small amounts when you try it. There is no Devnet mode.

## Contents

1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Architecture](#architecture)
4. [Prerequisites](#prerequisites)
5. [Run it locally](#run-it-locally)
6. [Environment variables](#environment-variables)
7. [Database migrations](#database-migrations)
8. [Supabase Auth settings](#supabase-auth-settings)
9. [Make yourself an admin](#make-yourself-an-admin)
10. [Tests and checks](#tests-and-checks)
11. [Build without environment values](#build-without-environment-values)
12. [Deploy to Vercel](#deploy-to-vercel)
13. [Quick tour for judges](#quick-tour-for-judges)
14. [Security notes](#security-notes)
15. [Known limitations](#known-limitations)
16. [Project structure](#project-structure)
17. [Documentation](#documentation)
18. [License](#license)

## Features

- **Accounts.** Sign up with email and password, verify the email, choose a username. People pay you by that username.
- **Wallet connection.** Connect Phantom, Solflare, Jupiter Wallet, Backpack or Trust Wallet through the Wallet Standard (browser extension or in-app browser). Phantom, Solflare and Backpack also have a mobile deep link flow. You prove ownership by signing a Sign In With Solana message.
- **Pay by username or address.** Normal Pay accepts a username or a valid Solana address. Pick any eligible token you hold and an amount in your preferred currency (NGN, USD or EUR).
- **Recipient gets.** *Send as is* sends the exact token you chose (a direct transfer, no swap). *Convert to USDC* swaps it through Jupiter so the recipient receives USDC. The default is set in Settings.
- **Invoices.** Merchants create invoices in NGN, USD or EUR, share a link or QR code, and are paid in USDC. Signed in payers can use any eligible token. Guests pay with USDC without an account.
- **Receipts.** Every payment has a receipt page with a PNG and a PDF download.
- **Refunds.** A merchant can refund a confirmed invoice payment from the receipt page. The refund is also verified on chain.
- **Activity, sales and token portfolio.** Pages for payment history, merchant sales and the tokens in your wallet with live prices.
- **QR scanner and Solana Pay transfer links.** Scan a Paydeck QR code with the camera.
- **Reconciliation.** Payments that are not final yet are re-checked automatically, so a closed browser tab does not lose a payment.
- **Admin review.** Administrators review payments that need a decision and approve or reject lost wallet recovery requests (a 48 hour cooldown applies).

## Tech stack

| Area | Technology |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Database and auth | Supabase (PostgreSQL with Row Level Security, Supabase Auth) |
| Blockchain | Solana Mainnet through your RPC provider, Wallet Standard, `@solana/addresses`, `tweetnacl` |
| Swaps | Jupiter Swap API V2 (`/order` and `/execute`) |
| Market data | CoinGecko API (prices and token metadata only) |
| Email | Supabase Auth SMTP (verification, reset) and Nodemailer (wallet recovery notices) |
| Receipts | `pdf-lib`, `next/og` image rendering, bundled Inter font |
| Tests | Vitest, PGlite and a throwaway local PostgreSQL |
| Hosting | Vercel (with Vercel Cron) and GitHub Actions for backup reconciliation |

## Architecture

Each outside service has one job and one place in the code. Nothing crosses these boundaries.

| Provider | Used for | Never used for |
|---|---|---|
| Jupiter | Swap routing and execution (`src/lib/jupiter`) | Prices, liquidity, token metadata |
| CoinGecko | Prices (USD, plus direct NGN and EUR token prices for display), token metadata, fiat rates (`src/lib/market`) | Routing, verification |
| Solana RPC | Reading and checking transactions, sending direct transfers (`src/lib/solana`) | Prices |
| Supabase | Accounts, payments, invoices, refunds. The payment and refund rules live in SQL functions with RLS | Holding keys |
| Wallet | Signing | Reporting that a payment succeeded |

Payment flow:

1. **Quote.** The server builds an order. For *Convert to USDC* it asks Jupiter for a quote. For *Send as is* and guest USDC invoices it builds a direct transfer. The server records the order and its expected amounts first.
2. **Sign.** The payer's wallet signs the transaction. The app never sees a private key.
3. **Submit.** The signed transaction goes back to the server. The server submits it (through Jupiter `/execute` for swaps, through the RPC for direct transfers) and stores the signature.
4. **Verify.** The server independently reads the transaction from Solana at `finalized` commitment and compares mint, recipient, amounts and the payer's debit with the stored order. Only a match marks the payment Paid. An unclear result is retried and ends in Requires Review. It is never treated as success.
5. **Reconcile.** Immediately after submission, then through persisted retries, a GitHub Actions job every 5 minutes and a daily Vercel Cron, the server re-checks payments that are not final. Overlapping runs are safe because each payment is claimed atomically in SQL.

The full design is in [`paydeck-spec/ARCHITECTURE.md`](paydeck-spec/ARCHITECTURE.md) and [`paydeck-spec/PAYMENT_FLOWS.md`](paydeck-spec/PAYMENT_FLOWS.md).

## Prerequisites

| You need | Details |
|---|---|
| Node.js | Node.js 22.18 or newer (Node 22 LTS). An `.nvmrc` is included. |
| npm | Comes with Node. The repository uses `package-lock.json`. |
| Supabase project | The free tier works. [supabase.com](https://supabase.com). |
| CoinGecko API key | A free **Demo** key or a paid key. [coingecko.com/en/api](https://www.coingecko.com/en/api). The key must match the base URL you set (see the table below). |
| Solana Mainnet RPC URL | From any RPC provider. The public `api.mainnet-beta.solana.com` endpoint is rate limited and not suitable for real use. |
| Solana wallet | Phantom, Solflare, Jupiter Wallet, Backpack or Trust Wallet, with a little SOL (network fees) and some USDC. |
| Jupiter API key | Optional. Without it the keyless tier and its stricter rate limits apply. [developers.jup.ag](https://developers.jup.ag). |
| SMTP account | Optional for the app (wallet recovery notices). Supabase Auth emails use SMTP configured in the Supabase dashboard (for example Gmail with an app password). |
| Linux x64, `bash`, network | Only for `npm run pg:test` (it downloads PostgreSQL binaries). |

## Run it locally

```bash
git clone https://github.com/oxmoriarty/paydeck.git
cd paydeck
npm ci
cp .env.example .env.local
```

Then:

1. Create a Supabase project and apply the migrations ([Database migrations](#database-migrations)).
2. Set the Supabase Auth URLs ([Supabase Auth settings](#supabase-auth-settings)).
3. Fill in `.env.local` ([Environment variables](#environment-variables)). Use these exact values for the local URLs and keep the port in step with the port you run on:

   ```dotenv
   NEXT_PUBLIC_APP_URL=http://localhost:3000
   SIWS_DOMAIN=localhost:3000
   SIWS_URI=http://localhost:3000
   ```

   Always open the app at `http://localhost:3000`, not `127.0.0.1`. The server rejects state changing requests whose `Origin` differs from `NEXT_PUBLIC_APP_URL`, and the wallet sign in message is bound to `SIWS_DOMAIN`.
4. Check the configuration. It prints each variable as `ok`, `missing` or `invalid` and never prints a value. It exits with code 1 while a required variable is not ok:

   ```bash
   npm run config:check
   ```

5. Start the app and open [http://localhost:3000](http://localhost:3000):

   ```bash
   npm run dev
   ```

`npm install` also works, but `npm ci` installs exactly the locked versions.

## Environment variables

Copy `.env.example` to `.env.local` (it is git ignored). Only `NEXT_PUBLIC_` names reach the browser. Everything else is server only. `npm run config:check` reads `.env.local` and the process environment.

"Required" means the app or `config:check` fails without it.

| Variable | Required | Side | Purpose and where to get it | Example format |
|---|---|---|---|---|
| `NEXT_PUBLIC_APP_URL` | Yes | Public | Public origin of the app. Local: `http://localhost:3000`. Production: your Vercel domain. | `https://paydeckapp.vercel.app` |
| `NEXT_PUBLIC_SOLANA_NETWORK` | Optional | Public | Informational. Only `mainnet-beta` is accepted. Keep the value from `.env.example`. | `mainnet-beta` |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Public | Supabase dashboard, Project Settings, API, Project URL. | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Public | Same page, the `anon` public key. Safe in the browser because RLS limits it. | long string |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server only | Same page, the `service_role` key. Must differ from the anon key. Never expose it. | long string |
| `COINGECKO_API_KEY` | Yes | Server only | Your CoinGecko API key. It must belong to the plan of the base URL below. | `CG-...` |
| `COINGECKO_API_BASE_URL` | Yes | Server only | No default. Demo key: `https://api.coingecko.com/api/v3`. Paid key: `https://pro-api.coingecko.com/api/v3`. The host picks the key header (`x-cg-demo-api-key` or `x-cg-pro-api-key`). | `https://api.coingecko.com/api/v3` |
| `JUPITER_API_KEY` | Optional | Server only | Jupiter Portal key. Empty means the keyless tier. | long string |
| `JUPITER_API_BASE_URL` | Optional | Server only | Leave empty to use the built in default `https://api.jup.ag/swap/v2`. | `https://api.jup.ag/swap/v2` |
| `SOLANA_RPC_URL` | Yes | Server only | Solana Mainnet RPC endpoint from your provider. | `https://<provider>/<key>` |
| `SOLANA_RPC_FALLBACK_URL` | Optional | Server only | Second RPC used for reads only, and only when the primary is unreachable or returns a non 2xx status. Must differ from `SOLANA_RPC_URL`. | `https://<other-provider>/<key>` |
| `SOLANA_USDC_MINT` | Yes (`config:check` and payments) | Server only | Mainnet USDC mint. Keep the value from `.env.example`. | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| `SOLANA_USDC_TOKEN_PROGRAM` | Yes (`config:check` and payments) | Server only | SPL Token program. Keep the value from `.env.example`. | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` |
| `PAYMENT_ORDER_EXPIRY_SECONDS` | Optional | Server only | How long a quote stays valid. Integer 15 to 600. Empty means 60. | `60` |
| `SIWS_DOMAIN` | Yes | Server only | Bare host of the app with the port if any. No scheme, no path. Local: `localhost:3000`. | `paydeckapp.vercel.app` |
| `SIWS_URI` | Yes | Server only | Full origin of the app. Local: `http://localhost:3000`. | `https://paydeckapp.vercel.app` |
| `RATE_LIMIT_SECRET` | Yes | Server only | Random secret of at least 16 characters, used to bind rate limit and sign in data. Create one with `openssl rand -hex 32`. | 64 hex characters |
| `ADMIN_RATE_LIMIT_READ_PER_MIN` | Optional | Server only | Admin read requests per minute, integer 1 to 10000. Default 60. | `60` |
| `ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN` | Optional | Server only | Admin evidence reads per minute. Default 30. | `30` |
| `ADMIN_RATE_LIMIT_MODIFY_PER_MIN` | Optional | Server only | Admin changes per minute. Default 5. | `5` |
| `ADMIN_RATE_LIMIT_RELEASE_PER_MIN` | Optional | Server only | Failed invoice releases per minute. Default 3. | `3` |
| `ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN` | Optional | Server only | Admin requests per IP per minute before sign in is checked. Default 120. | `120` |
| `ADMIN_TRUSTED_PROXY_HOPS` | Optional on Vercel, required elsewhere in production | Server only | Number of trusted reverse proxies that append to `X-Forwarded-For`. On Vercel the platform header is used and this stays empty. | `1` |
| `PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN` | Optional | Server only | Public invoice payment orders per caller (IP and wallet) per minute. Default 10. | `10` |
| `PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN` | Optional | Server only | Public invoice payment orders per invoice per minute. Default 120. | `120` |
| `RECONCILE_SECRET` | Yes for `config:check`. The app runs without it, but the reconcile routes stay at 403. | Server only | Bearer secret for `POST /api/internal/payments/reconcile` and `/api/internal/wallet-recovery/complete`. At least 24 characters. Create one with `openssl rand -hex 32`. | 64 hex characters |
| `CRON_SECRET` | Optional (needed for Vercel Cron) | Server only | Vercel Cron sends this as the bearer token. Set it to the same value as `RECONCILE_SECRET`, at least 24 characters, letters and numbers only (`openssl rand -hex 32` qualifies). | same as `RECONCILE_SECRET` |
| `INVOICE_SETTLEMENT_TOLERANCE_BPS` | Optional | Server only | Invoice minimum settlement tolerance in basis points, integer 0 to 100. Default 50. An invalid value is rejected, never defaulted. | `50` |
| `TOKEN_2022_TRANSFER_FEE_SUPPORT` | Optional | Server only | `true` or `false`. Default `false`: tokens that charge a transfer fee are rejected. Leave `false` unless you have tested it live. | `false` |
| `SMTP_HOST` | Optional | Server only | SMTP server for wallet recovery notices. If any of `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` is empty, the app reports "not configured" and never claims an email was sent. | `smtp.gmail.com` |
| `SMTP_PORT` | Optional | Server only | Port. 465 uses TLS. Default 465. | `465` |
| `SMTP_USER` | Optional | Server only | SMTP user name. | `you@gmail.com` |
| `SMTP_PASS` | Optional | Server only | SMTP password. For Gmail use an app password. | 16 characters |
| `SMTP_FROM` | Optional | Server only | Sender address. | `Paydeck <you@gmail.com>` |

Notes:

- The `ADMIN_*`, `PUBLIC_ORDER_*` and `ADMIN_TRUSTED_PROXY_HOPS` lines are commented out in `.env.example`. Remove the leading `#` to set one.
- Supabase Auth emails (sign up, password reset) are sent by Supabase with the SMTP settings in the Supabase dashboard, not by the `SMTP_*` variables.
- To use the Demo key, `COINGECKO_API_BASE_URL` must be `https://api.coingecko.com/api/v3`. A Demo key against the `pro-api` host is rejected by CoinGecko.

## Database migrations

The 26 files in `supabase/migrations/` must be applied **in filename order, oldest first**. Stop at the first error. Do not skip files, even those that add features that were later removed from the app.

**Method 1: Supabase SQL editor (no tools to install).**

1. Open your project, SQL Editor, New query.
2. For each file, in order from `20261211000000_foundation.sql` to `20261231050000_refund_invoice_only.sql`, paste the file content and Run.

   List the order with `ls supabase/migrations`.

**Method 2: Supabase CLI.**

Use a current CLI through `npx supabase@latest` (version 3.6.0 when this was written). The steps:

```bash
npx supabase@latest init          # creates supabase/config.jsonc, keeps the existing migrations
npx supabase@latest login
npx supabase@latest link <project-ref>
npx supabase@latest db push --remote --dry-run   # preview, changes nothing
npx supabase@latest db push --remote             # lists the migrations, answer yes to apply
```

- `<project-ref>` is the part of your project URL before `.supabase.co`. `link` asks for the database password. You can also set it with the `SUPABASE_DB_PASSWORD` environment variable.
- `init` may ask optional questions. Answer no. The generated `supabase/config.jsonc` is local and not needed in the repository (it is in `.gitignore`).
- `db push` applies every migration in order, asks once for confirmation (the default is No), and records them in `supabase_migrations.schema_migrations`. Later pushes skip migrations already applied.
- In CLI v3, `db push` targets the local database unless you pass `--remote`.
- Older CLI (v2): use `npx supabase@2 db push` (v2 targets the linked project) or add `--linked`. If `--remote` is rejected as an unknown flag, you are on v2. `init` then creates `supabase/config.toml`, which is also ignored by git.
- If you already applied migrations by hand in the SQL editor, do not run `db push` against that database. The CLI has no history of them and would try to apply them again. Use the SQL editor for new migrations, or, as an advanced option, mark them as applied with `supabase migration repair` (see the [CLI reference](https://supabase.com/docs/reference/cli/supabase-migration-repair)).

On a fresh project, run it on an empty database and apply everything once. The data deleting steps in `paydeck-spec/SUPABASE_RUNBOOK.md` only matter for a database that already held data from an earlier version.

Check afterwards, in the SQL editor:

```sql
select proname from pg_proc
 where proname in ('settle_payment','claim_payment_reconcile','replace_wallet','publish_invoice','admin_reopen_for_verification');
-- expect 5 rows
```

## Supabase Auth settings

In the Supabase dashboard:

1. **Authentication, Providers:** enable Email and turn on **Confirm email**.
2. **Authentication, URL Configuration:**
   - **Site URL:** `http://localhost:3000` for local use, or your production origin (for example `https://paydeckapp.vercel.app`).
   - **Redirect URLs:** add all of these, using your own origin in place of the production one:
     - `http://localhost:3000/auth/confirm**`
     - `http://localhost:3000/auth/callback**`
     - `https://paydeckapp.vercel.app/auth/confirm**`
     - `https://paydeckapp.vercel.app/auth/callback**`

     If an entry is missing, Supabase falls back to the Site URL and the email link breaks.
3. **Authentication, Emails, Templates.** Replace the link line in these two templates so the email carries a token the server verifies (this also makes links work when opened on another device):
   - *Reset Password*:

     ```html
     <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password/update">Reset your password</a></p>
     ```

   - *Confirm signup*:

     ```html
     <p><a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email">Confirm your email</a></p>
     ```

   - Do **not** change the *Magic Link* template. The wallet recovery email code flow uses it and it must keep showing `{{ .Token }}`.
4. **Authentication, Emails, SMTP Settings (recommended).** The built in Supabase mailer is heavily rate limited. For Gmail: turn on 2-Step Verification, create an app password, then enable custom SMTP with host `smtp.gmail.com`, port `465`, your Gmail address as user and sender, and the app password as password. Keep the app password only in the Supabase dashboard and in your local `.env.local` if you also want `SMTP_*`.

The app cannot read these dashboard settings, so `npm run config:check` cannot verify them. Details: [`paydeck-spec/SUPABASE_RUNBOOK.md`](paydeck-spec/SUPABASE_RUNBOOK.md), section 4 and 6.

## Make yourself an admin

There is no admin UI for granting access. Sign up in the app first, then find your user id in Supabase (Authentication, Users, copy the UUID) and run this in the SQL editor:

```sql
insert into public.admin_users (user_id, note)
values ('<your-auth-user-uuid>', 'first admin');
```

The table has the columns `user_id`, `note`, `created_at` and `disabled_at`. After that, open `/admin/review`. To remove access, set `disabled_at` to `now()` for that row.

## Tests and checks

| Command | What it does | Needs |
|---|---|---|
| `npm run typecheck` | `tsc --noEmit` | Nothing else |
| `npm run lint` | ESLint | Nothing else |
| `npm test` | Vitest unit and integration tests. The integration tests run the real migrations on an in-process PostgreSQL (PGlite). | No secrets, no network |
| `npm run pg:test` | Concurrency tests against a real throwaway PostgreSQL on localhost (port 54329, override with `PG_TEST_PORT`). On first run it installs the PostgreSQL binaries into `.pg-test/`. It never touches a hosted database. | Linux x64, `bash`, network on first run |
| `npm run build` | Production build | No secrets (see below) |
| `npm run config:check` | Reports which variables are set and plausible | Node.js 22.18 or newer |

On this branch the typecheck, lint, unit and integration tests, the real PostgreSQL tests (`npm run pg:test`) and the production build all pass. The PostgreSQL suites are skipped by `npm test` and run by `npm run pg:test`. Tests use labelled test doubles for Jupiter, CoinGecko, Solana RPC and wallets. They do not call live providers.

## Build without environment values

Checked on a fresh clone of this branch: `npm ci` and `npm run build` succeed with **no** `.env.local` and no environment variables. The server reads and validates its configuration lazily when a request needs it, so a missing value fails that request, not the build. `npm run config:check` is the tool that tells you what is missing: it names each missing variable, never prints a value, and exits with code 1 until every required variable is ok.

## Deploy to Vercel

1. Complete the Supabase steps above for your production origin.
2. Create a Vercel project from this repository (framework Next.js, detected from `vercel.json`).
3. In Project Settings, Environment Variables, add every variable from the table above for **Production** (and Preview if you use previews). Mark `SUPABASE_SERVICE_ROLE_KEY`, `COINGECKO_API_KEY`, `JUPITER_API_KEY`, `RATE_LIMIT_SECRET`, `RECONCILE_SECRET`, `CRON_SECRET` and `SMTP_PASS` as sensitive.
4. Set `NEXT_PUBLIC_APP_URL` and `SIWS_URI` to the exact production origin and `SIWS_DOMAIN` to its host. A preview URL needs its own values.
5. Set `CRON_SECRET` to the same value as `RECONCILE_SECRET`. `vercel.json` then schedules two daily Vercel Cron calls:
   - `/api/internal/payments/reconcile` at 04:00 UTC
   - `/api/internal/wallet-recovery/complete` at 04:30 UTC
6. Deploy. Check that `POST /api/internal/payments/reconcile` returns 403 without a bearer token and 200 with `Authorization: Bearer <RECONCILE_SECRET>`.
7. **Backup reconciliation every 5 minutes (GitHub Actions).** In the repository, Settings, Secrets and variables, Actions, add:

   | Secret | Required | Value |
   |---|---|---|
   | `PAYDECK_RECONCILE_URL` | Yes | `https://<your-domain>/api/internal/payments/reconcile` |
   | `RECONCILE_SECRET` | Yes | Same value as the app's `RECONCILE_SECRET` |
   | `PAYDECK_RECOVERY_URL` | Optional | `https://<your-domain>/api/internal/wallet-recovery/complete` |

   The workflow `.github/workflows/reconcile.yml` runs on the default branch only. Without `PAYDECK_RECOVERY_URL` it shows a warning on each run and recovery completes through the daily Vercel Cron. Public repositories have scheduled workflows disabled after 60 days without activity.

More detail and troubleshooting: [`paydeck-spec/DEPLOYMENT.md`](paydeck-spec/DEPLOYMENT.md).

## Quick tour for judges

Use the live demo at [paydeckapp.vercel.app](https://paydeckapp.vercel.app) or your own local setup. Payments use real funds on Mainnet, so keep amounts small (for example 0.5 USDC).

1. **Sign up** at `/signup` with an email and password, open the verification link, then pick a username.
2. **Connect a wallet** (Phantom or another supported wallet) and sign the sign in message. Nothing is sent and no fee is charged.
3. **Pay a username.** Open Pay, enter another Paydeck username, an amount and a token. Review the summary, then try both *Send as is* (the recipient gets the exact token) and *Convert to USDC* (swapped through Jupiter).
4. **Create an invoice.** In Settings choose Switch to Merchant (a one way change), then open Invoices. Choose NGN, USD or EUR, publish it and copy the link or QR code.
5. **Pay the invoice as a guest.** Open the invoice link in a private window, connect a wallet and pay in USDC without an account.
6. **Check the receipt.** Open the receipt page, wait for the payment to show Paid (after finalized verification) and download the PNG and the PDF.
7. **Refund.** As the merchant, open the receipt of the paid invoice and start a refund. Approve it in the wallet and watch it verify.

To test with two accounts on your own machine, use two browser profiles with two different wallets. A wallet cannot pay itself.

## Security notes

- **Non custodial.** Private keys never leave the wallet. The server only handles transactions that the payer has already signed.
- **Server side verification.** Paid status comes only from the finalized on-chain transaction read by the server. The payment amounts, mint and recipient are checked against the stored order.
- **Row Level Security** is on for every table in `public`. Payment and refund writes go through service role only SQL functions.
- **Secrets.** Server only variables never use a `NEXT_PUBLIC_` name. A test (`tests/unit/env-boundary.test.ts`) fails if a secret name reaches client code or `.next/static`.
- **Request protection.** Same origin checks on state changing routes, a per request nonce Content Security Policy (`src/proxy.ts`), security headers in `next.config.ts`, and database backed rate limits that fail closed.
- **Internal routes** accept only a bearer token equal to `RECONCILE_SECRET` or `CRON_SECRET` (constant time compare, 24 characters minimum).
- **Wallet changes.** Replacing a wallet needs signatures from the old and the new wallet. A lost wallet recovery has a 48 hour cooldown and an admin review.

Full model: [`paydeck-spec/SECURITY.md`](paydeck-spec/SECURITY.md).

## Known limitations

- Solana **Mainnet only**. There is no Devnet or test mode.
- Hosted Supabase, live Jupiter, live CoinGecko, real wallets on every device and the scheduled GitHub Actions run have not all been verified end to end. [`paydeck-spec/HANDOFF.md`](paydeck-spec/HANDOFF.md) lists what was confirmed live and what was not. Mobile wallet flows in particular were not tested on every device.
- Jupiter has no exact output mode. For *Convert to USDC*, sufficiency is judged at quote time. A fill at the slippage limit can leave an invoice Underpaid.
- Without a Jupiter API key the keyless rate limit applies, so several quotes in a row can take several seconds.
- Wallets that hold more than 300 token mints are only partly priced.
- Vercel Hobby allows one cron run per day. A payment nobody is watching can wait for the GitHub Actions job or the daily sweep. Use a frequent scheduler for production.
- Refunds work for invoice payments only, not for direct username payments.
- Tokens with a Token-2022 transfer fee are rejected unless `TOKEN_2022_TRANSFER_FEE_SUPPORT=true`, which has not been verified live.
- The migrations were tested on PGlite and a local PostgreSQL. The tables of the removed embedded wallet and passkey features remain in the schema, unused.

## Project structure

| Path | Contents |
|---|---|
| `src/app` | Next.js App Router pages and API routes |
| `src/features` | Client feature components (checkout, invoices, refunds, onboarding, wallet) |
| `src/components` | Shared UI components |
| `src/lib` | Pure logic: payment rules, quote math, Solana parsing and verification, CoinGecko and Jupiter adapters |
| `src/server` | Server only wiring (Supabase service client, provider clients, services) |
| `src/proxy.ts` | Content Security Policy with a per request nonce |
| `src/assets/fonts` | Inter font used for receipts, with its license |
| `supabase/migrations` | Schema, RLS and the SQL functions that hold payment and refund rules |
| `tests` | Vitest unit, integration and real PostgreSQL concurrency tests |
| `scripts` | `check-config.mjs` and `pg-test.sh` |
| `public/brand` | Logos used to attribute data sources and identify wallets |
| `paydeck-spec` | Specification, decisions, runbooks and handoff notes |
| `.github/workflows` | `reconcile.yml` backup reconciliation schedule |
| `.kiro` | Developer tooling only (CoinGecko MCP config and agent skill). Not part of the app. |
| `vercel.json` | Vercel Cron schedule |

## Documentation

All of it lives in [`paydeck-spec/`](paydeck-spec/README.md):

| File | Topic |
|---|---|
| [`SUPABASE_RUNBOOK.md`](paydeck-spec/SUPABASE_RUNBOOK.md) | Supabase setup, migrations, Auth, SMTP |
| [`DEPLOYMENT.md`](paydeck-spec/DEPLOYMENT.md) | Vercel, environment, schedulers, operations |
| [`TESTING.md`](paydeck-spec/TESTING.md) | Test strategy and commands |
| [`ARCHITECTURE.md`](paydeck-spec/ARCHITECTURE.md) | System boundaries |
| [`PAYMENT_FLOWS.md`](paydeck-spec/PAYMENT_FLOWS.md) | Payment lifecycle and settlement |
| [`SECURITY.md`](paydeck-spec/SECURITY.md) | Threat model and controls |
| [`HANDOFF.md`](paydeck-spec/HANDOFF.md) | Evidence log and open items |
| [`DECISIONS.md`](paydeck-spec/DECISIONS.md) | Decision log |

## License

Paydeck is released under the [MIT License](LICENSE), copyright 2026 oxmoriarty. Third party material (the Inter font under the SIL Open Font License, brand logos and npm dependencies) is described in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
