# Controlled Low-Value Mainnet Acceptance Procedure

Status: **not performed.** This procedure is run by the account owner only, by hand. Nothing in the codebase, a script or an agent may move funds, sign, or call Mainnet on the owner's behalf. Every result in this document is `Not tested` until the owner records it.

## Ground rules

- Use a dedicated test merchant account and two wallets you control. Use small amounts (for example about 1 USDC per payment). Never use a wallet that holds meaningful funds.
- The app is non-custodial. The payer signs in their own wallet. Nothing here uses a private key outside the wallet.
- Stop at the first unexpected result. Do not retry with larger amounts. Record the transaction signature and the Paydeck reference.
- Evidence must not contain secrets, seed phrases, API keys, session cookies or full signed transaction payloads. Signatures and Solana addresses are public and fine.
- Never mark anything Paid by hand. Settlement must come from the backend's finalized RPC verification.

## Prerequisites

1. `npm run config:check` exits 0 (all required variables present). This does not prove they work.
2. Hosted Supabase set up and tested per SUPABASE_RUNBOOK.md.
3. App deployed (or run locally over HTTPS reachable by the wallet) with `NEXT_PUBLIC_APP_URL`, `SIWS_DOMAIN` and `SIWS_URI` equal to the exact origin.
4. CoinGecko key, Jupiter access and an RPC endpoint working (the first request in section A confirms this).
5. `RECONCILE_SECRET` set. The scheduled sweep is a backup. Immediate verification after execute is the primary path.
6. Payer wallet funded with a little SOL for fees and the input token. Merchant wallet has no requirement beyond a little SOL for a refund fee.

## A. Connect, SIWS and signing (per wallet)

Repeat for Phantom and Solflare (mandatory), then Jupiter Wallet, Backpack and Trust Wallet if available.

1. Connect: open the app, connect the wallet, and confirm the displayed address is right.
2. SIWS: sign the login message. Confirm the message shows the exact domain and a nonce. Confirm a second use of the same signed message is rejected.
3. Signing: later, in section B, confirm the wallet shows the transaction for signing and returns a signed transaction.
4. Refund signing (section K) needs `solana:signAndSendTransaction`. A wallet without it must show the explanation, not a broken button.

## B. Order, execute, USDC settlement

1. Create a personal-to-personal or invoice payment for a small USDC amount, paying with SOL or another token.
2. Confirm the order shows a server-computed amount, the recipient resolved by the server, and a countdown.
3. Sign. Confirm the status moves Awaiting signature, Submitted, Confirming.
4. Confirm the destination USDC account received the amount in an explorer. Record the signature.

## C. Finalized verification

1. The payment becomes Paid only after the backend sees the transaction at `finalized`. Poll the status and confirm it does not show Paid at `confirmed`.
2. In the payment's evidence, compare `usdcReceived`, `swapInput` and `feeLamports` with the explorer.

## D. Invoice (merchant)

1. Create an invoice, save it as a draft first and confirm the pay link returns not found. Publish it.
2. Pay it as a guest in a private window. Confirm the invoice moves Open, Processing, Paid, and the receipt page shows the evidence.

## E. Normal Pay

1. Pay a Paydeck username with USDC and confirm Paid after finalization.
2. Pay a username with another eligible token and confirm the recipient receives USDC.

## F. Underpayment

1. Invoice tolerance is 50 bps: the minimum is the target minus 0.5 percent, rounded up. Pay an invoice below that minimum only if the route naturally produces it. Do not try to craft an underpayment by editing transactions: the signed transaction must equal the ordered one.
2. Expected result: Underpaid, terminal, the invoice is consumed and cannot be topped up. If you cannot produce one safely, record `Not tested` with the reason.

## G. Duplicate signature

1. Submit the same signed transaction again through the execute route (use the app's retry or a repeated request with the same idempotency key). Expected: the same payment is returned, no second settlement, no second Jupiter charge.
2. A second payment trying to reuse a signature must fail with `signature_in_use`.

## H. Ambiguous response reconciliation

1. This is hard to trigger on purpose. If a real timeout or network drop happens at execute, expect status Confirming with `execute_ambiguous`.
2. Expected: the backend verifies on chain immediately and again on the persisted retry schedule (30 seconds, doubling, up to 3600 seconds, 36 attempts). It becomes Paid only if finalized and matching, Failed only if the blockhash expired with no transaction, otherwise Requires Review.
3. If you cannot trigger it, record `Not tested`. Do not simulate by editing database rows on the production project.

## I. Scheduled reconciliation

1. Call `POST /api/internal/payments/reconcile` with `Authorization: Bearer <RECONCILE_SECRET>` from your own terminal. Expected: 200 with counts. Without the header or with a wrong value: 403. Do not paste the secret into chat or logs.

2. After adding `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET` as GitHub repository secrets, run the "Reconcile payments" workflow with "Run workflow" and expect a green run with `HTTP status: 200`. Then wait for two scheduled runs (about ten minutes, they can be late) and record their run URLs. Status: Not tested.
3. Confirm the primary path: a payment is verified by the immediate attempt right after `/execute`, before any scheduled run. The schedulers are only backups.

## J. Admin Review

1. If a payment lands in Requires Review, sign in as an admin and open `/admin/review`. Use Verified successful or Verified failed only (both re-run verification). Confirm an audit row appears.

## K. Refund

1. As the merchant, refund one paid invoice partially, then the remainder. Sign in the merchant wallet.
2. Expected: the refund is Paid out only after the backend verifies a finalized USDC transfer of the exact amount from the merchant wallet to the payer wallet. Totals never exceed the paid amount.
3. A wallet with only `solana:signTransaction` must be refused with an explanation (D-11).

## Results table (all untested)

Fill in with `Pass`, `Fail` or `Not tested`, the date, the wallet version and the signature or reference. The current value of every cell is `Not tested`.

| Wallet | Connection | Authentication (SIWS) | Signing | Refund |
|---|---|---|---|---|
| Phantom | Not tested | Not tested | Not tested | Not tested |
| Solflare | Not tested | Not tested | Not tested | Not tested |
| Jupiter Wallet | Not tested | Not tested | Not tested | Not tested |
| Backpack | Not tested | Not tested | Not tested | Not tested |
| Trust Wallet | Not tested | Not tested | Not tested | Not tested |

| Scenario | Result |
|---|---|
| Order and execute | Not tested |
| USDC settlement | Not tested |
| Finalized verification | Not tested |
| Invoice (draft, publish, guest pay) | Not tested |
| Normal Pay (username, USDC and token) | Not tested |
| Underpayment | Not tested |
| Duplicate signature | Not tested |
| Ambiguous response reconciliation | Not tested |
| Scheduled reconciliation endpoint | Not tested |
| Admin Review decision | Not tested |
| Refund (full and partial) | Not tested |

## Fixture capture for the run

Public historical Jupiter transactions in `tests/fixtures/jupiter-mainnet/public-historical` are not part of this acceptance and prove nothing about Paydeck. The folder `tests/fixtures/jupiter-mainnet/paydeck-acceptance` is **empty** and stays empty until the owner performs this run. For each Paid payment in the table above, fetch the finalized transaction (command in `tests/fixtures/jupiter-mainnet/README.md`), save it there with the payment reference, expected recipient and amounts, and add a verifier test. Include at least one SOL input, one SPL input, one payment that creates the recipient USDC account and one underpayment. Do not mark any scenario passed because a public fixture verified.

## After the run

Record in HANDOFF.md: date, operator, app version (commit), each signature, and each result. A failure is a defect: open it, do not mark the item as passed, and do not hide it.

## L. QR scanner (device check, not part of the Mainnet proof)

1. On an HTTPS deployment scan an invoice QR and a receive QR with the in-app scanner on a phone and a desktop with a webcam, signed in and signed out. Expected: invoice opens `/i/<reference>`; personal signed in opens Pay, signed out goes to login and then Pay.
2. Scan an external URL QR. Expected: rejected, not opened. Deny the camera: paste fallback works. Close the panel: camera indicator off. Record browser, OS and result. Untested.
