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
| M. USDC direct payment by a signed in user | Not tested |
| N. SOL shortfall block | Not tested |
| O. Preferred currency estimate | Not tested |
| P. Public order rate limit | Not tested |
| Q. Transfer fee token (flag stays OFF until this passes) | Not tested |

## Fixture capture for the run

Public historical Jupiter transactions in `tests/fixtures/jupiter-mainnet/public-historical` are not part of this acceptance and prove nothing about Paydeck. The folder `tests/fixtures/jupiter-mainnet/paydeck-acceptance` is **empty** and stays empty until the owner performs this run. For each Paid payment in the table above, fetch the finalized transaction (command in `tests/fixtures/jupiter-mainnet/README.md`), save it there with the payment reference, expected recipient and amounts, and add a verifier test. Include at least one SOL input, one SPL input, one payment that creates the recipient USDC account and one underpayment. Do not mark any scenario passed because a public fixture verified.

## After the run

Record in HANDOFF.md: date, operator, app version (commit), each signature, and each result. A failure is a defect: open it, do not mark the item as passed, and do not hide it.

## M. USDC direct payment by a signed in user

1. Sign in as a payer whose wallet holds USDC and a little SOL. Pay a username with a small USDC amount, then pay a published invoice in USDC.
2. Expected: no swap quote, no route or price impact rows, and the order is a direct USDC transfer to the recipient. For an invoice the amount is the full invoice USDC amount, not the lower minimum.
3. Sign. Confirm the status moves Awaiting signature, Submitted, Confirming, Paid only after finalized verification. Compare the received USDC with the explorer. Record the signature.
4. Expected: no Jupiter `/order` or `/execute` call is made for this payment (check the server logs for the absence of calls).

## N. SOL shortfall block

1. Use a payer wallet with USDC but with less SOL than a transfer needs (network fee plus any recipient token account rent plus the 10,000 lamport margin). Start a USDC payment.
2. Expected: no transaction is returned and the payer sees "You need about X SOL for network fees. Add SOL to your wallet and try again." Nothing is sent. Add SOL and retry: the order is created.
3. Do the same for a swap payment with a wallet short of SOL. Expected: a refusal with `insufficient_sol` ("Your wallet does not have enough SOL for network fees.").

## O. Preferred currency estimate

1. In settings, change the preferred currency to NGN, then EUR, then USD. Reload on a second device signed in to the same account.
2. Expected: the choice persists across devices. The portfolio, Pay amount field, dashboard received total, sales totals and activity use that currency. USDC amounts stay exact and primary. Fiat values are labelled estimates. Compare one value with an independent rate source and record the difference.

## P. Public order rate limit

1. Against a published test invoice, request the guest payment order more than the per caller limit (default 10 per minute) from one network address using the app, not a load tool. Expected: `429` with a `Retry-After` header, and the page shows a try again message. Wait for the window and confirm a new order works.
2. Request an unknown or cancelled invoice reference repeatedly. Expected: the same unavailable answer as before, and it does not use up the allowance of a real payer on the same address (see D-28).
3. Do not use this step to stress the production RPC. Stop after the first `429`.

## Q. Token-2022 transfer fee token (live, owner only)

The setting `TOKEN_2022_TRANSFER_FEE_SUPPORT` is `false` by default and must stay `false` for every other step above. Whether Jupiter's quote already includes a Token-2022 transfer fee is not known (D-26).

1. Pick a real Token-2022 token with a `transferFeeConfig` that you hold in the test wallet, with a visible market on CoinGecko and a Jupiter route. Confirm first with the flag OFF that the token is shown as unsupported and cannot be paid.
2. Set `TOKEN_2022_TRANSFER_FEE_SUPPORT=true` on the test deployment only. Make one small payment (value about 1 USDC) with that token to a username or an invoice.
3. From the explorer compare: the amount that left the payer, the fee withheld by the token program, the amount the swap received, and the USDC the recipient got. Compare with the Jupiter quote `inAmount` and `outAmount` for the order (server logs, no secrets).
4. Decide: if the quote already accounts for the fee, Paydeck's added fee makes the payer pay the fee twice. In that case do NOT enable the flag for that token. A code follow-up is needed to skip the add-on for such tokens, because only the single flag exists and there is no per token switch. If the quote did not include the fee and the recipient got at least the expected USDC, the step passes.
5. Enable the flag on production only after this step passes and is recorded in HANDOFF.md. Otherwise leave it `false`.

## L. QR scanner (device check, not part of the Mainnet proof)

1. On an HTTPS deployment scan an invoice QR and a receive QR with the in-app scanner on a phone and a desktop with a webcam, signed in and signed out. Expected: invoice opens `/i/<reference>`; personal signed in opens Pay, signed out goes to login and then Pay.
2. The public landing page has no scanner and must not request the camera. Confirm no camera prompt appears on `/`. A signed in visitor who opens `/login` is forwarded to the app.
3. Scan an external URL QR. Expected: rejected, not opened. Deny the camera: paste fallback works. Close the panel: camera indicator off. Record browser, OS and result. Untested.

## S. Address recipient
Pay a fresh System account address, an existing wallet, a Paydeck wallet (username shown), your own wallet (refused), a token account, a mint and a program (refused). Confirm funds arrive for the intended owner.

## T. Send as is
Pay with a non-USDC token and Recipient gets Send as is: recipient receives the exact token, receipt shows the token amount, no refund action, sales shows `sent_as_is_payments` outside the USDC total. Repeat with SOL (rent minimum for an empty recipient) and a Token-2022 fee token.

## U. Solana Pay transfer request
Scan a plain address and a transfer request (with reference and memo). Check recipient, token and amount lock, reference and memo on chain, and that a transaction request is refused. **To verify against docs.solanapay.com**: memo ordering and spec details (the site was unreachable from the sandbox).

## V. Recipient gets default
Change the default in Settings, confirm Normal Pay uses it, and that invoices stay USDC.

## R. Embedded wallet device check (Openfort, 2027-01-11, untested)
Prerequisites: setup steps in DEPLOYMENT.md done, both migrations applied, a small balance. Use a real browser and device.
1. Create a wallet with a passkey. Expected: no second login, wallet address shown, Openfort's own screens do not appear. Record browser, OS and result.
2. On a device or browser without passkey PRF support, create a wallet. Expected: Paydeck's password dialog opens (minimum 12 characters, warning). Sign in on a second device and recover with the password.
3. Force another passkey failure (cancel the prompt). Expected: the error and a "Create a wallet with a password instead" button, no automatic switch.
4. Open Deposit. Send a small amount to the address. Expected: QR and copy work, balance appears.
5. Pay with a swap, a direct USDC payment, Send as is, and a Solana Pay transfer. Expected: each signs once and the server submits. Check network fees come from the wallet.
6. As an embedded merchant, refund a confirmed USDC payment. Expected: submit-signed succeeds and finalized verification confirms it.
7. Settings, Export key. Expected: key hidden until Reveal; with the passkey check on, a passkey prompt first, then Openfort verification; key shown 30 seconds, then removed (also on Hide, tab switch, leaving Settings). Check the network tab shows no key sent to Paydeck.
8. Turn Passkey confirmation at Send on, pay and refund (passkey asked before the wallet signs), then turn it off. Record browsers, including one without `getPublicKey`.
8a. Passkey reset (needs migration `20261231020000`, email delivery set up, check on). Settings, "I lost my passkey". Expected: a code email arrives at the registered email. Enter it, request the reset. Expected: a request email arrives, Settings shows the completion time (48 hours) and Cancel reset, and Send still asks for the passkey. Cancel, expected: the check stays on. Request again and wait the full period (or move `completes_at` in a test database). Expected: after the daily sweep or the next Settings visit the check is off, a completion email arrives, and the check can be turned on again. With only a stolen session (sign in older than 15 minutes, or no email code) the request is refused. Record browsers and email provider.
9. Log out. Expected: the Openfort session ends and a new login needs the Supabase login again.
10. Replace the wallet type with funds moved out first. Expected: warning shown, recovery request returns 403 for the embedded wallet.
11. Check the browser console for Content Security Policy violations on every step above.
12. The 402 behaviour (plan limit reached) cannot be tested cheaply. It is listed as unverified.

## W. Wallet signing device tests (D-46, untested)
Run with small amounts on Mainnet, one row per wallet, platform and flow. Record wallet and version, OS, browser, and result. Expected result everywhere: after the user approves in the wallet, the payment ends Confirmed or shows a clear message that nothing was charged. Never a charge without a Paydeck result, never two payments.
1. Wallets: Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet. Platforms: desktop extension, Android in-app browser, iOS in-app browser, Android deeplink return, iOS deeplink return (Phantom, Solflare, Backpack only), embedded wallet. Skip combinations a wallet does not offer and write "not offered".
2. For each combination run these flows: (a) Pay a USDC invoice, (b) Send as is with SOL, (c) Send as is with an SPL token, (d) Convert to USDC with a swap, (e) guest invoice checkout, (f) Solana Pay transfer, (g) SIWS login, (h) wallet link, (i) refund as merchant (needs `solana:signAndSendTransaction`; Phantom deeplink refund is unsupported and must be explained).
3. Before each run set `SIWS_DOMAIN` to the exact page host including port (no scheme or path) and `SIWS_URI` to the origin. Open the app on that host, sign in, and expect the wallet prompt. Then check a preview or alternate host with a mismatched value: Phantom should refuse with error -32000 and Paydeck should show a retryable error. Fix the value, do not weaken the check.
4. Phantom extension and app: repeat (a), (b) and (d) several times. Expected: Lighthouse and priority fee additions are accepted, no "wallet changed" message. Record in the server log the `wallet_signing_refused` entries (should be none) and `execute_wallet_additions_accepted`.
5. Solflare, Backpack, Jupiter Wallet, Trust Wallet: after approval, expected Confirmed. If refused, copy the `wallet_signing_refused` log (wallet, platform, flow, rule) so the rule can be reviewed. Do not loosen the rule without a documented reason.
6. Message signing: if a wallet wraps the message, login still succeeds. If it fails, record whether the wallet shows a different text from the Paydeck text.
7. Failure safety: reject the prompt in the wallet (expect no charge and a retry button), close the app before returning (expect Pending or recoverable from the payment page, no second payment), and pay with a nearly empty SOL balance (expect the shortfall block before signing).
8. Convert with JupiterZ: if a wallet adds checks and the payment is refused, the message says the wallet added extra checks, and a retry uses another route.
9. After each run check the explorer: one transaction, correct amount and recipient, and the Paydeck status matches the chain.
10. Report results in the results table. Any case where the user approved and Paydeck ended in an unexplained state is a defect.
