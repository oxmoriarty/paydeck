# Deployment and Environment Configuration

## Deployment target

- Vercel for the initial hackathon deployment.
- Supabase Free for Auth and PostgreSQL.
- Gmail SMTP for Supabase Auth emails.
- Mainnet Solana.
- No paid API/service or card-required tier may be introduced without explicit approval.

Vercel Hobby plan terms may restrict commercial usage. Treat this as the approved hackathon deployment target, not a blanket production commercial hosting recommendation. Verify current terms.

## Environment variables

Create `.env.example` with names and safe placeholders only. Never commit real values.

```dotenv
# Public application
NEXT_PUBLIC_APP_URL=
NEXT_PUBLIC_SOLANA_NETWORK=mainnet-beta
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=

# Server-only Supabase
SUPABASE_SERVICE_ROLE_KEY=

# CoinGecko server-only
COINGECKO_API_KEY=
COINGECKO_API_BASE_URL=

# Jupiter server-only
JUPITER_API_KEY=
JUPITER_API_BASE_URL=

# Solana RPC server-only
SOLANA_RPC_URL=
SOLANA_RPC_FALLBACK_URL=
# Optional. Solana RPC reads only, used when the primary is unreachable or returns non-2xx.
# Never used for CoinGecko or Jupiter data.

# Payment configuration
# Also set INVOICE_SETTLEMENT_TOLERANCE_BPS (default 50, integer 0 to 100, invoices only).
SOLANA_USDC_MINT=
SOLANA_USDC_TOKEN_PROGRAM=
PAYMENT_ORDER_EXPIRY_SECONDS=

# Security
SIWS_DOMAIN=
SIWS_URI=
APP_ENCRYPTION_SECRET=
RATE_LIMIT_SECRET=
```

Use only variables actually required by the chosen implementation. Do not expose server-only variables through `NEXT_PUBLIC_`. Avoid introducing encryption secrets unless the implementation has a concrete use for them.

## Required configuration (checkpoint 6 audit, 2026-12-29)

Names below are the ones the code reads (`src/lib/env.ts`, `src/lib/config-check.ts`, `.env.example`). `APP_ENCRYPTION_SECRET` in the older sample block above is not read by any code and is not required.

| Variable | Side | Required | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SOLANA_NETWORK` | public | yes (network is informational) | The only `NEXT_PUBLIC_` names allowed. The anon key is public by design and is limited by RLS. |
| `SUPABASE_SERVICE_ROLE_KEY` | server only | yes | Used for all server writes and for guest invoice reads. |
| `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL` | server only | yes | Market data only. |
| `JUPITER_API_KEY`, `JUPITER_API_BASE_URL` | server only | optional key | Routing and execution only. |
| `SOLANA_RPC_URL` | server only | yes | Chain reads, guest USDC sends, verification. `SOLANA_RPC_FALLBACK_URL` is optional, reads only. |
| `SOLANA_USDC_MINT`, `SOLANA_USDC_TOKEN_PROGRAM` | server | yes | Settlement mint and its token program. |
| `SIWS_DOMAIN`, `SIWS_URI`, `RATE_LIMIT_SECRET` (16+ chars) | server | yes | Sign in with Solana, unchanged in this phase. |
| `INVOICE_SETTLEMENT_TOLERANCE_BPS` | server | no | Unset or empty gives 50. Integer 0 to 100. Any other value is rejected at startup of the invoice flow and by `config:check`, never silently defaulted. |
| `RECONCILE_SECRET` | server | yes for reconciliation | 24+ characters. Unset keeps the reconcile route at 403. |
| `CRON_SECRET` | server | only for Vercel Cron | Same value as `RECONCILE_SECRET`. `vercel.json` schedules `/api/internal/payments/reconcile` (04:00) and `/api/internal/wallet-recovery/complete` (04:30) daily. |
| `PAYMENT_ORDER_EXPIRY_SECONDS`, `ADMIN_*`, `SMTP_*` | server | no | See `.env.example`. |

`tests/unit/env-boundary.test.ts` checks that no secret has a `NEXT_PUBLIC_` name, that client components never reference server only names, and (when `.next` exists, so run it after `npm run build`) that `.next/static` contains no server only variable name.

## Setup checklist

1. Create Supabase project.
2. Configure email/password auth and verification.
3. Configure Gmail custom SMTP and test delivery.
4. Apply database migrations.
5. Verify RLS.
6. Obtain CoinGecko access under an approved no-cost plan and verify endpoints.
7. Obtain Jupiter access under an approved free/no-card option if required.
8. Select and verify free no-card RPC provider.
9. Configure Vercel environment variables.
10. Deploy preview and run smoke tests.
11. Configure production URL/domain and SIWS domain binding.
12. Run controlled Mainnet payment verification.
13. Recheck all provider limits and plan terms.

## Operations

- Monitor API 429s, stale CoinGecko data, failed orders, and RPC errors.
- Alert on payments stuck in Submitted/Confirming/Requires Review.
- Never log secrets or private transaction payloads.
- Back up database according to available plan capability; verify restore procedure.
- Document Supabase inactivity pause behavior and operational recovery.

## Phase 5 implementation notes (Kiro, 2026-12-10)

Nothing below has been run on Vercel or a hosted Supabase project. The deploy steps are for the user.

### Files
- `vercel.json`: framework and one daily cron for the reconciliation sweep.
- `.env.example`: every variable. `CRON_SECRET` and `RECONCILE_SECRET` are new in Phase 5 and Phase 3.
- `supabase/migrations/*.sql`: apply in filename order. The newest is `20261214000000_phase5_refunds.sql`.

### Deploy order
1. Create the Supabase project. In SQL editor (or `supabase db push` with the CLI), apply every migration in order.
2. Verify RLS on the hosted project: sign in as two test users and confirm each sees only its own rows, that a client cannot insert into `invoices` or `refunds`, and that `select public.create_refund(...)` fails for a signed in user.
3. Configure Gmail SMTP in Supabase Auth, send a verification and a reset email (D-09).
4. Set Supabase Auth site URL and redirect URLs to the production origin (`/auth/confirm`, `/auth/callback`) and update the email templates (SUPABASE_RUNBOOK.md section 4).
5. Create the Vercel project from the repository. Set every variable from `.env.example` for Production (and Preview if you use previews). Mark `SUPABASE_SERVICE_ROLE_KEY`, provider keys, `RATE_LIMIT_SECRET`, `RECONCILE_SECRET` and `CRON_SECRET` as sensitive. Use the same value for `RECONCILE_SECRET` and `CRON_SECRET` (letters and numbers only, at least 24 characters).
6. Set `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN` and `SIWS_URI` to the exact production origin. A preview URL needs its own values, otherwise the same origin check and SIWS binding reject requests.
7. Deploy. Run the smoke test below.

### Smoke test after deploy
- `GET /` returns 200 with a `content-security-policy` header containing a nonce and no `unsafe-inline` in `script-src`.
- Sign up, verify email, choose username, connect Phantom, sign the message.
- `GET /api/tokens` returns a list (needs CoinGecko key).
- Quote only: create an order and stop before signing.
- `POST /api/internal/payments/reconcile` without a secret returns 403, with `Authorization: Bearer <RECONCILE_SECRET>` returns 200 with counts.
- Controlled Mainnet payment, then a refund from the receipt page (see HANDOFF.md).

### Reconciliation fallback (D-08)
In flight payments and refunds are also reconciled on demand: the checkout and refund screens call the reconcile and verify endpoints while the user waits, and a receipt can trigger a re-check. The scheduled sweep covers users who close the tab.

No cost scheduling options for Vercel, from most to least preferred:
1. **Vercel Cron on Hobby.** `vercel.json` defines `0 4 * * *`. Vercel docs (checked 2026-12-10, https://vercel.com/docs/cron-jobs/usage-and-pricing) say Hobby cron jobs can run once per day at most, with timing precision of about an hour, and that a more frequent expression fails the deployment. Vercel sends `CRON_SECRET` as `Authorization: Bearer`. The route accepts `GET` for this. Limitation: a stuck payment can wait up to a day for the sweep.
2. **GitHub Actions schedule (committed, needs two repository secrets).** `.github/workflows/reconcile.yml` runs every five minutes and on manual dispatch. See "GitHub Actions reconcile workflow" below. Scheduled runs can be delayed or skipped, and GitHub disables them after 60 days without repository activity on public repositories.
3. **An external free cron service** (any service that can send a POST with a bearer header). Check its terms and that no card is required.
4. **Supabase `pg_cron` with `pg_net`** calling the same route. Needs the extensions enabled and stores the secret in the database. Not configured.

### Phase 6 reconciliation model and scheduler research
Immediate verification after `/execute` is the primary path. The scheduled sweep is only a backup, and retry state is persisted in the database (see PAYMENT_FLOWS.md). The sweep handles at most 25 due payments per call and is safe to call at any frequency and from several schedulers at once.

Hobby limit: `vercel.json` keeps the single daily cron `0 4 * * *`. Do not add a more frequent expression: Hobby rejects it at deploy time (source above). With only that cron, due retries are also processed opportunistically on backend activity (each payment status poll schedules up to 2 due retries after responding) and by the manual re-check, so an open checkout or receipt page keeps retries moving. A payment nobody watches can wait for the daily sweep. The retry limit (36 attempts, about 29 hours at the capped hourly spacing) only counts attempts that actually run, so on the daily cron an unwatched payment is retried once a day. Use a frequent external scheduler for production.

Free external scheduler, verified from official pages on 2026-12-10 (terms can change, recheck before relying on them):
- **cron-job.org** ([features](https://cron-job.org/en/), [API limits](https://docs.cron-job.org/rest-api.html)). The site states: jobs run up to once per minute, custom HTTP method, headers and body, execution history, failure notifications, "absolutely free and financed entirely by voluntary donations". No payment method is mentioned or requested for the free service (an account with an email address is required). It has no dedicated secret store: the bearer token sits in the job's custom header inside your account, so enable multi-factor authentication on the account and rotate `RECONCILE_SECRET` if the account is ever exposed. Suggested job: `POST https://<app>/api/internal/payments/reconcile`, header `Authorization: Bearer <RECONCILE_SECRET>`, every 5 minutes. Not configured by this repository.
- **GitHub Actions schedule** ([events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). Shortest interval is 5 minutes, runs can be delayed or dropped under load (avoid minute 0), only the default branch runs, public repositories disable schedules after 60 days without repository activity. Standard runners are free in public repositories. Private repositories draw on the plan's included compute (GitHub Free: $12 per month) and usage is blocked when it runs out without a payment method. The secret goes in repository secrets, which is a real secret store. The workflow is committed as `.github/workflows/reconcile.yml` and needs only the repository secrets `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET`.

The GitHub Actions workflow is committed, but it does nothing useful until the user adds the two repository secrets and a deployment exists. Until then retries run through the immediate attempt, opportunistic processing on backend activity, manual re-check and the daily Vercel cron. This is documented, not hidden: payments are never marked Paid without verification, and unresolved ones end in Requires Review.

cron-job.org remains a valid alternative to the workflow. Record in HANDOFF.md which scheduler you actually run.

### GitHub Actions reconcile workflow (final hardening, FEAT-007)
Reconciliation hierarchy (user spec sections 9 and 12):
1. Immediate reconciliation when Jupiter `/execute` returns a signature. This is the primary path. It is not changed, delayed or disabled by anything below.
2. Persisted retries with capped backoff (`min(30 * 2^(n-1), 3600)` seconds, 36 attempts, about 29 hours, then Requires Review).
3. GitHub Actions backup, every five minutes (`.github/workflows/reconcile.yml`).
4. Vercel daily cron backup (`vercel.json`, `0 4 * * *`, plus `30 4 * * *` for wallet recovery completion). Both stay unchanged because Hobby allows at most one run per day per cron.

Workflow facts: triggers `schedule` (`*/5 * * * *`) and `workflow_dispatch`. `permissions: {}`. Two independent jobs, `reconcile` and `recovery` (no `needs`, so one failing does not stop the other). Each has `timeout-minutes: 4` and its own concurrency group (`paydeck-reconcile`, `paydeck-recovery`) with `cancel-in-progress: false`, so runs queue instead of overlapping or killing a sweep. The `recovery` job POSTs to `PAYDECK_RECOVERY_URL` (the wallet recovery completion route) with the same `RECONCILE_SECRET`. If `PAYDECK_RECOVERY_URL` is not set it emits a `::warning::` annotation (visible on the run summary every time) and succeeds, so recovery completion then falls back to the daily Vercel cron. The job still succeeds because the secret is optional, but the warning keeps a forgotten secret from being silent. Each job has one shell step, no third party actions, no checkout. It sends `POST` with `Authorization: Bearer <RECONCILE_SECRET>` to `PAYDECK_RECONCILE_URL`. The header is passed to `curl` through a config on stdin, so the secret is never in the URL, query or process arguments. It fails with a clear message when a secret is missing, when the URL is not https, when no response arrives (`--max-time 60`, two retries) or when the status is not 2xx. It prints only the HTTP status and the response size, never the secret or the body. The workflow has no reconciliation logic. It only calls the existing route.

Why overlap is safe: the route claims due payments with an atomic SQL claim and a lease, so Actions runs, the daily Vercel cron, the opportunistic status poll and the immediate attempt can run at the same moment without settling a payment twice. Tested in `tests/integration/reconcile-retries.test.ts` ("duplicate concurrent scheduler runs claim a payment once and settle once") and the real PostgreSQL suite.

Add the secrets (the user does only this, the workflow file is already in the repository): GitHub repository, Settings, Secrets and variables, Actions, New repository secret.
- `PAYDECK_RECONCILE_URL`: full URL, for example `https://<your-domain>/api/internal/payments/reconcile`.
- `PAYDECK_RECOVERY_URL` (optional): full URL, for example `https://<your-domain>/api/internal/wallet-recovery/complete`. Completes recovery requests that are past the cooldown and approved or not requiring review. The route re-checks everything in `complete_wallet_recovery`, so an early or repeated call is harmless.
- `RECONCILE_SECRET`: the same value as the app's `RECONCILE_SECRET` environment variable (at least 24 characters).
Scheduled workflows run only from the default branch, so the workflow must be merged into it.

Manual run: Actions tab, "Reconcile payments", "Run workflow". Logs: open the run, then the "Call reconcile endpoint" or "Call wallet recovery completion endpoint" step. A healthy run shows `HTTP status: 200`.

Troubleshooting:
- "secrets must both be set": add the missing secret (a secret defined only in an Environment or in Dependabot secrets is not visible here).
- HTTP 403: `RECONCILE_SECRET` differs from the deployment's value, or the deployment has no secret of 24 or more characters.
- HTTP 503: payments are not configured on the deployment (see `npm run config:check`).
- HTTP 401, 404 or an HTML body behind a redirect: wrong URL, or Vercel deployment protection is blocking the request.
- No runs appear: scheduled runs may be delayed or skipped under load. Public repositories get scheduled workflows disabled after 60 days without repository activity, re-enable them in the Actions tab. Forks do not run schedules until enabled.
- Cost: free standard runners in public repositories. A private repository uses plan minutes (GitHub Free includes a monthly allowance). Every five minutes is about 8,640 short runs per month, each billed at one minute minimum, so check the allowance before using it on a private repository.
- Visibility: workflow logs of a public repository are public. The logs contain only the status and a byte count.

### Operations
- Logs: one JSON line per event (`event`, `at`, `level`, redacted fields). Useful events to alert on in Vercel logs: `payment_db_error`, `market_data_failure`, `refund_verification_mismatch`, `reconcile_failed`, `refund_reconcile_failed`, `reconcile_sweep_failure`, `payment_order_failure`, `payment_execute_failure`, `refund_create_failure`, `refund_verify_failure`.
- Stuck work: payments in Submitted, Confirming or Requires review, refunds in Submitted or Requires review. The sales page shows a Needs review count. There is no automatic alerting. Add a Vercel log drain or a periodic manual query if you need it.
- Requires review never resolves itself without a matching on chain result. Check the transaction in an explorer, then decide manually. There is no admin screen.
- Supabase Free pauses an inactive project after a period of inactivity (verify the current period in the Supabase dashboard). A paused project makes every route fail. Unpause in the dashboard. The daily cron keeps the database active only if the sweep touches it, which it does.
- Backups: the Free plan does not provide downloadable backups to rely on (verify current plan). Export with `pg_dump` on a schedule if the data matters. Restore has not been tested.

### Content Security Policy
`src/proxy.ts` sets a nonce based policy on every request, and the root layout awaits `connection()` so every page is rendered per request (no static page caching). `script-src` has no `unsafe-inline`. Residual: `style-src` still allows `unsafe-inline`. `connect-src` is limited to the app origin and Supabase. A wallet extension that injects its own scripts is not affected by the page policy. Verified locally with `next start` that every script tag carries the nonce from the response header. Not verified in a browser with Phantom or Solflare installed.

## Scheduling architecture (2026-12-28)

Payment reconciliation (primary and backups):
1. Immediate check after Jupiter `/execute` returns a signature. Primary path.
2. Persisted retries: `payments.next_retry_at` with capped exponential backoff (30 s doubling, cap 3600 s, 36 attempts, then Requires Review). Unchanged.
3. GitHub Actions `reconcile` job every 5 minutes, POST `PAYDECK_RECONCILE_URL`. Backup.
4. Vercel cron daily 04:00 UTC, GET `/api/internal/payments/reconcile`. Second backup.

Recovery completion (independent of payments):
5. GitHub Actions `recovery` job every 5 minutes, POST `PAYDECK_RECOVERY_URL`.
6. Vercel cron daily 04:30 UTC, GET `/api/internal/wallet-recovery/complete`.

Authentication: both internal routes accept only `Authorization: Bearer` equal to `RECONCILE_SECRET` or `CRON_SECRET` (constant time compare, secret of at least 24 characters, otherwise 403). Sent in a curl config on stdin, never in a URL or argument. Clients cannot supply a payment status or choose a recovery.

Idempotency: payment attempts are claimed atomically in SQL with a 60 s lease (`claimReconcile`), so overlapping runs cannot settle twice and a crashed worker's claim expires. The sweep never executes or signs a payment, it only verifies on chain state; an ambiguous result (not found, not finalized, RPC error) schedules a retry and is never treated as a definitive failure. Recovery completion runs only through `complete_wallet_recovery`, which re-checks state, the 48 hour cooldown, cancellation and merchant approval under a row lock, so an early or repeated call is a no-op. Neither sweep takes a lock shared with the other.

Failure behavior: the two jobs have no `needs`, separate concurrency groups (`cancel-in-progress: false`) and separate exit codes. A failed recovery sweep does not stop reconciliation and the reverse. Non 2xx, no response, a missing secret or a non https URL each fail the job. Failed runs are visible per job in GitHub Actions. Logs contain only the HTTP status and the response size.

Retry behavior: `curl --max-time 60 --retry 2 --retry-delay 5` retries only transient failures (timeouts, connection errors, HTTP 408, 429, 500, 502, 503, 504). Retrying the POST is safe because both routes are idempotent as described above. Worst case is about 3 x 60 s + 10 s, inside the 4 minute job timeout. Manual `workflow_dispatch` runs and the five minute schedule can overlap safely: the same concurrency group queues them and the SQL claims make any overlap harmless.

Recovery sweep failures: the route returns HTTP 500 when any completion throws, so the `recovery` job fails and GitHub notifies you. `PAYDECK_RECOVERY_URL` stays optional on purpose (existing deployments keep working and the daily cron is a fallback, at most about 24 hours late); the warning annotation appears on every run. Set it to get five minute completion.

Missing `PAYDECK_RECOVERY_URL`: the recovery job emits a `::warning::` annotation on every run and exits 0 (the secret is optional, the daily Vercel cron still completes recoveries). The reconcile job fails on a missing secret.

## Embedded wallets (Openfort, optional)
Off unless both keys are set and valid and migration `20261231000000` is applied. With nothing set, no Openfort code, host or button appears.

Variables (all public, no Openfort secret key is needed and none must be set in Vercel):
- `NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY`: `pk_test_` or `pk_live_`.
- `NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY`: the Shield publishable key.
- `NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL` (optional): https only, no credentials, query or fragment, no key. Invalid values fall back to the public default for the cluster (`https://api.mainnet-beta.solana.com` or `https://api.devnet.solana.com`). Never reuse the server `SOLANA_RPC_URL`. `config:check` flags equality.
- The cluster follows `NEXT_PUBLIC_SOLANA_NETWORK` (devnet only for the exact value `devnet`).

Steps:
1. Apply migrations `20261231000000_embedded_wallets.sql` then `20261231010000_passkey_send_check.sql` in the Supabase SQL editor.
2. Create an Openfort project at dashboard.openfort.io (free plan, 2,000 operations a month, hard stop at 402).
3. In API keys copy the publishable key (`pk_test_` for sandbox, `pk_live_` for live). Do not put a secret key in Vercel.
4. In Embedded wallet keys (Shield) click Create keys, store the encryption share when shown (shown once), and copy the Shield publishable key.
5. In Providers add the Supabase provider with the Supabase project URL and the anon or publishable key of the same project (repeat per environment).
6. Add the production origin (https://paydeckapp.vercel.app) and each preview origin as allowed origins in the Openfort project. Openfort sets `frame-ancestors` for its iframe from these.
7. Do not configure gas sponsorship. Leave fee sponsorship off.
8. In Vercel set the two keys (and optionally the RPC URL).
9. Redeploy and run `npm run config:check`.
10. Run MAINNET_ACCEPTANCE.md step R.

Content Security Policy: when enabled, `frame-src` and `child-src` add `https://embed.openfort.io`, and `connect-src` adds `https://api.openfort.io`, `https://embed.openfort.io`, `https://shield.openfort.io` and the browser RPC origin (https and wss). With keys set but the migration missing the hosts are allowed but nothing loads.

Plan limit: at 2,000 operations a month Openfort answers 402 and Paydeck shows "Paydeck wallet signing is unavailable right now. Try again later."

Passkey check note: the WebAuthn rpId is the host of `NEXT_PUBLIC_APP_URL`. Passkeys registered on production do not work on preview deployments or other hosts.

## Dependabot

`.github/dependabot.yml` configures Dependabot version updates. Every week it checks the npm dependencies and the GitHub Actions used by `.github/workflows/reconcile.yml`. Minor and patch npm updates are grouped into one pull request. Each major npm update gets its own pull request. At most 5 npm pull requests are open at a time.

Dependabot only opens pull requests. It never changes `main` by itself, and nothing is auto-merged. Review each pull request and let CI run before merging.

Action required from the repository owner: in GitHub, open Settings > Code security and turn on "Dependabot alerts" and "Dependabot security updates". These are repository settings, and the bot token cannot change them.
