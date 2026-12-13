# Wallet signing audit (D-46 input)

Audited 2027-01 on branch `wallet-signing-hardening` (base `4a86654`). Scope: every place a user approves something in a wallet on Paydeck, what a wallet is documented to change before or while signing, and what the server does with the result. Nothing here was tested on a real wallet or device. Where a vendor documents nothing, this file says "docs silent" and Paydeck cannot promise anything about that behavior.

Principle (unchanged): the server builds every transaction and message. A signed result is accepted only if it matches what the server ordered, with narrow documented exceptions in `src/lib/solana/message-compare.ts`.

## 1. Inventory of signing flows

Call sites found with `grep` for `signTransaction`, `signAndSendTransaction`, `signMessage`: `src/features/wallet/wallet-standard.ts` (Wallet Standard), `src/features/wallet/deeplink/` (Phantom, Solflare, Backpack encrypted deeplinks), `src/features/wallet/embedded-signer.ts` and `src/features/embedded/openfort-host.tsx` (Openfort, sign-only), `src/features/account/replace-wallet.tsx` and `src/features/onboarding/onboarding.tsx` (message signing).

All payments, including guest invoice checkout and Solana Pay, end in one function: `executePayment` in `src/lib/payments/service.ts`, called only from `src/app/api/payments/execute/route.ts`. Guest invoice checkout creates its order through `src/app/api/public/invoices/[reference]/payment-order` and Solana Pay through `src/app/api/payments/transfer-request` followed by the normal order route with `extras` (references, memo). So both use the D-44 and D-45 comparison. No payment path compares exact bytes only.

| Flow | Wallet call | Server check that refuses a changed result | Platforms |
| --- | --- | --- | --- |
| Normal Pay, direct USDC | `solana:signTransaction` (or deeplink `signTransaction`) | `compareOrderedMessage`: same bytes, or Lighthouse-only additions (D-44). Payer signature required. Server broadcasts through RPC. | Desktop extension, mobile in-app browser, mobile browser deeplink (Phantom, Solflare, Backpack) |
| Send as is, SOL and SPL | same | same as above (direct router, `direct_token`) | same |
| Convert, aggregator swap (metis, dflow, okx) | same | `compareOrderedMessage` resolving v0 lookup tables to real addresses and comparing by effect (D-47, replaces the identical tables rule of D-45). A modified swap must be fully signed and goes to Jupiter `/execute`, then to RPC if Jupiter refuses it. | same |
| Convert, JupiterZ (RFQ) | same | Any wallet addition is refused (`order_binding`, market maker signed the original message). Orders request `excludeRouters=jupiterz`. | same |
| Authenticated invoice payment, direct and swap | same | same as the matching rows above, plus invoice revalidation and `record_submission` | same |
| Guest invoice checkout | same | same as above, with guest proof (`guestWallet` equals payer wallet) | same |
| Solana Pay transfer with references and memo | same | same as direct rows. References are read-only non-signers on the transfer instruction, memo is a Memo program instruction. Both are part of the ordered message. | same |
| Refund, external wallet | `solana:signAndSendTransaction` (deeplink `signAndSendTransaction` for Solflare and Backpack only) | Wallet sends. Server verifies the finalized chain result from balances in `src/lib/solana/verify-refund.ts`: signer, destination account, amount, source debited, blockhash. Extra instructions do not matter. | Desktop extension, in-app browser, Solflare and Backpack deeplink. Phantom deeplink refund unsupported (deprecated method). |
| Refund, embedded (Openfort) | sign-only | `submitSignedRefund` in `src/lib/refunds/service.ts`: exact message bytes of the server built refund (two variants for the recipient token account), one signer, signature verified. Nothing to add, so exactness is kept. | Embedded only (not configured in production) |
| SIWS login and signup | `solana:signMessage` or deeplink `signMessage` | `verifySiwsSignature` in `src/lib/solana/siws.ts`: Ed25519 over the exact UTF-8 bytes of the message the server rebuilds from the stored challenge. Domain, nonce, expiry and address come from the stored row. | all |
| Wallet link | same | same, purpose `wallet-link` | all |
| Wallet replace (old wallet and new wallet) | same, two signatures | same, purposes `wallet-replace-old`, `wallet-replace-new` | all |
| Lost wallet recovery proof | same | same, purpose `wallet-recovery` | all |
| Embedded wallet link proof | Openfort `signMessage` | same verification, `/api/wallet/embedded/link` | embedded |

Paths that still require exact bytes: embedded refund (by design) and message signing (exact message text; see gap G2). Everything else tolerates documented wallet additions.

The deeplink return step posts the signed transaction to the same execute endpoint as the Wallet Standard path (`payment-flows.ts`), so deeplink results go through the same comparison.

## 2. What the current comparison accepts

`compareOrderedMessage` returns `same`, `wallet_additions`, or `different`. It accepts additions only for the Lighthouse program, only with read-only non-signer accounts (accounts the order already had keep their ordered flags), with an unchanged fee payer, signers, blockhash, version and lookup table entries, and with every ordered instruction present, unchanged and in order. It refuses everything else, including ComputeBudget instructions, a replaced blockhash, a changed version, a reordered instruction, an added memo, and any instruction touching a changed amount or recipient.

## 3. Official documentation findings

All pages fetched with `web_fetch` while writing this audit.

### Phantom

- Lighthouse. [Transaction Validation](https://docs.phantom.com/developer-powertools/lighthouse): a transaction submitted to Phantom "may be augmented with Lighthouse assertion instructions before being submitted to the network", the on chain transaction differs from the submitted one, and an assertion can make an otherwise valid transaction fail. Docs say nothing about where the instructions are placed, which program ids, or whether this differs by platform. Handled since D-44 and D-45.
- Priority fees. [Solana priority fees](https://docs.phantom.com/developer-powertools/solana-priority-fees): Phantom "automatically calculates and applies" priority fees to dapp generated transactions when (1) no signature is present, (2) no existing priority fee instruction (`computeUnitBudget` or `computeUnitLimit`) exists, (3) the result stays under 1232 bytes. It applies to `signAndSendTransaction`, `signTransaction` and `signAllTransactions` "across all environments (extension, mobile in-app browser, deeplinks, mobile wallet adapter)". Paydeck direct transfers contain no ComputeBudget instruction, so Phantom may add ComputeBudget instructions to them. Paydeck refuses that today (gap G1). The docs do not say which instructions are added, their order, or the price range.
- Transaction warnings. [Domain and transaction warnings](https://docs.phantom.com/developer-powertools/domain-and-transaction-warnings): if Phantom cannot simulate a transaction it shows "This dApp could be malicious". Advice: sign with `signTransaction` then submit through your own RPC with preflight, limit to one signer, simulate with `sigVerify: false` first, use v1 where supported (Ledger does not sign v1). Paydeck uses one signer for transfers and swaps. Paydeck does not use v1.
- Signing methods. [Send a legacy transaction](https://docs.phantom.com/solana/sending-a-transaction): `signAndSendTransaction` is recommended. `signTransaction` is "not supported in the wallet standard implementation and may be removed in a future release" for the injected `window.solana` object, and is described as an option that is not recommended. Docs silent on whether Wallet Standard `solana:signTransaction` on the extension or mobile is affected. Paydeck uses the Wallet Standard feature. If a wallet lacks `solana:signTransaction`, Paydeck does not list it for paying.
- Deeplinks. [signTransaction](https://docs.phantom.com/phantom-deeplinks/provider-methods/signtransaction): returns the signed serialized transaction base58. Phantom "will not submit this transaction". [Deep link provider methods](https://docs.phantom.com/phantom-deeplinks/provider-methods) index in [llms.txt](https://docs.phantom.com/llms.txt): `signAndSendTransaction` is deprecated. [Limitations](https://docs.phantom.com/phantom-deeplinks/limitations): Android 500 KB, iOS 1 MB. Docs silent on whether deeplink signing adds Lighthouse, but the priority fee page says deeplinks are covered.
- Message signing. [Sign a message](https://docs.phantom.com/solana/signing-a-message) and [Sign-In-With standards](https://docs.phantom.com/developer-powertools/signing-a-message): Phantom parses recognized SIWS text and verifies it before the prompt. The message `domain` must equal the requesting page's exact host including port and a `uri` origin must match the page, otherwise error `-32000` with no prompt. [SIWS specification](https://github.com/phantom/sign-in-with-solana): `issuedAt` must be within 10 minutes of verification, `chainId` must be one of `mainnet`, `testnet`, `devnet`, `localnet` or the `solana:` forms, nonce at least 8 alphanumeric characters, statement without newlines. Paydeck's message uses domain `SIWS_DOMAIN`, `Chain ID: mainnet`, a 5 minute TTL and a statement on one line, which fits. Risk: `SIWS_DOMAIN` differing from the host the user is on (preview deployment, `www`, port). Docs say nothing about an off-chain message header for Phantom `signMessage`.
- Wallet Standard. [Wallet Standard](https://docs.phantom.com/developer-powertools/wallet-standard): warns against mutating transactions in place, says `solana:signTransaction` and `solana:signAndSendTransaction` are separate features and one may be missing, and says an extension test does not prove mobile or deeplink behavior. Paydeck builds a fresh byte array per request.

### Solflare

- Deeplinks. [signTransaction](https://docs.solflare.com/solflare/technical/deeplinks/provider-methods/signtransaction): same shape as Phantom, Solflare "will not submit this transaction", `signAndSendTransaction` is "the simplest and most recommended". Docs silent on added instructions, ComputeBudget, blockhash or version changes.
- Extension and mobile SDK. [Solflare Wallet SDK](https://docs.solflare.com/solflare/technical/integrate-solflare/solflare-wallet-sdk.md): `signTransaction`, `signAllTransactions`, `signAndSendTransaction`, `signMessage(bytes, 'utf8')`. Docs silent on modification of transactions.
- Docs index [llms.txt](https://docs.solflare.com/solflare/llms.txt) lists no page about transaction validation, fee injection or off-chain message headers. Docs silent.
- Hardware wallets: onboarding pages mention enabling blind signing for Ledger on Solana ([Connect a Ledger Wallet](https://docs.solflare.com/solflare/onboarding/mobile/connect-a-ledger-wallet.md)). Ledger signing of SIWS text may use the off-chain message format (see Solana spec below). Docs silent on how Solflare presents this to dapps.

### Backpack

- Deeplinks. [signTransaction](https://docs.backpack.app/deeplinks/provider-methods/signtransaction.md): same shape, Backpack "will not submit this transaction"; `signAndSendTransaction` recommended. Docs index [llms.txt](https://docs.backpack.app/llms.txt) lists only deeplink pages. Extension and in-app browser behavior: docs silent. Added instructions, ComputeBudget, blockhash, version: docs silent.

### Jupiter Wallet

- [Jupiter Wallet Extension](https://developers.jup.ag/docs/tool-kits/wallet-kit/jupiter-wallet-extension.md) is an integration guide through `@jup-ag/wallet-adapter`. It says nothing about transaction modification, assertions or fee injection. Docs silent.
- [Transaction Versions](https://developers.jup.ag/docs/swap/advanced/transaction-versions.md): "Not all wallet extensions can sign v1 transactions yet. Requesting v1 for a wallet that does not support it fails at signing." Paydeck requests v0 only (default) and its parser rejects version 1, so this does not apply. v1 puts the compute budget on the message config instead of instructions (the parser would not see it as an instruction).

### Trust Wallet

- `developer.trustwallet.com` redirected every path tried to `https://trustwallet.com/` (cross origin, not followed), and `docs.trustwallet.com` does not resolve. The marketing page [trustwallet.com](https://trustwallet.com/) has no developer content. No official Trust Wallet documentation on Solana transaction signing could be read. Docs silent (unreachable). No claim is made about Trust Wallet behavior.

### Wallet Standard and Solana

- [`solana:signTransaction`](https://raw.githubusercontent.com/anza-xyz/wallet-standard/master/packages/core/features/src/signTransaction.ts): the output is "Signed, serialized transaction", and "Returning a transaction rather than signatures allows multisig wallets, program wallets, and other wallets that use meta-transactions to return a modified, signed transaction." So the standard explicitly allows a wallet to return a modified transaction. `supportedTransactionVersions` may include `legacy`, `0`, `1`.
- [`solana:signMessage`](https://raw.githubusercontent.com/anza-xyz/wallet-standard/master/packages/core/features/src/signMessage.ts): output has `signedMessage` ("Message bytes that were signed. The wallet may prefix or otherwise modify the message before signing it.") and `signature`. Paydeck today reads only `signature` and verifies it over the original text, so a wallet that prefixes the message produces a signature Paydeck rejects (gap G2).
- [Off-chain message signing](https://docs.anza.xyz/proposals/off-chain-message-signing): signed bytes are `\xffsolana offchain` (16 bytes), version byte, then v0: application domain (32), format (1), signer count, signers, 2 byte length, message; v1: signer count, sorted signers, content. The first byte `0xff` can never be a transaction. Docs do not say which wallets wrap `signMessage` input in this header. Paydeck does not know which of its five wallets do (docs silent), so accepting the exact message text under both the raw and the documented header forms is the safe superset.
- ComputeBudget, blockhash replacement, reorder, partial signing for Backpack, Solflare, Jupiter Wallet, Trust Wallet: docs silent.

## 4. Gaps to fix (input to FEAT-003)

- G1. ComputeBudget. Phantom documents adding priority fee instructions (compute unit limit and price) to unsigned dapp transactions without them, on every platform. Direct transfers have none, so a Phantom user can be refused with "wallet changed the transaction" after approving. Fix: accept `SetComputeUnitLimit`, `SetComputeUnitPrice` (and `SetLoadedAccountsDataSizeLimit`) as wallet additions with no accounts, at most one of each, only when the ordered message has no ComputeBudget instruction of that kind, with caps on the limit and on the total priority fee. On aggregator swaps the Jupiter transaction already carries ComputeBudget instructions, so wallets that follow the Phantom rule will not add any; a wallet that overrides a price is refused unless within the caps (swap instructions stay unchanged).
- G2. Message signing. Wallet Standard allows `signedMessage` to differ from the input. Fix: send the wallet's `signedMessage` bytes with the signature (client), and have the server accept the signature over the exact message text or over that text wrapped in the Solana off-chain header (v0 and v1 forms), after rebuilding the message and checking the wrapped bytes contain exactly that text. Domain, nonce, expiry and address bindings stay as they are.
- G3. Blockhash replacement. No wallet documents it. Standard permits modified transactions. Decision for D-46: keep refusing, because the blockhash bounds the order lifetime. Refusal must say nothing was sent and nothing was charged, and be logged with the rule.
- G4. Refund external wallets. Chain verification already ignores added instructions. Gap: `blockhash_mismatch` would mark a refund where a wallet replaced the blockhash as a mismatch even though balances are right. Keep as is (documented, silent wallets) and record it as a limitation.
- G5. Diagnostics. Refusals do not record which wallet or platform produced the transaction. Add client supplied wallet name and platform (extension, in-app, deeplink, embedded), flow name and failed rule to the server log, with no secrets or full addresses.
- G6. Failure safety copy. A refused signed transaction sends nothing, and the message must say so plainly. An on chain failure caused by a wallet assertion must end as Failed with a reason and never be resubmitted or paid twice. Verify existing behavior and add tests.
- G7. SIWS domain. Phantom rejects a SIWS message whose domain is not the page host (including port). `config-check` already requires a bare host. Add the same-host reminder to the docs and the config check message. No code change to the message text.
- G8. Version 1 transactions. Paydeck rejects them, keeps requesting v0, and wallets that cannot sign v1 are not affected. Document only.

## 5. Not covered

No real wallet, device or browser was exercised. Behavior of Solflare, Backpack, Jupiter Wallet and Trust Wallet beyond the cited pages is unknown. Wallets may change behavior without notice. Paydeck handles the documented cases and refuses the rest safely, which can still block a payment, but never sends a transaction other than what the user approved and the server accepted.


## 6. Fixes applied (FEAT-003, D-46)

- G1. `compareOrderedMessage` accepts ComputeBudget SetComputeUnitLimit and SetComputeUnitPrice (no accounts, exact data length, at most one of each) added or changed by the wallet, on direct transfers and aggregator swaps, when the limit is at most 1,400,000 units and limit times price is at most 5,000,000 lamports (0.005 SOL). Every other ordered instruction must stay present, unchanged and in order. Heap frame, loaded accounts data size, malformed budget data and any other added program are refused. JupiterZ still refuses every modification. Paydeck does not add its own ComputeBudget instructions: acceptance within caps covers the Phantom behavior without changing the built transaction, the fee estimates or the SOL fee check. A wallet added priority fee is bounded by the cap, and if the payer's SOL cannot cover it the transaction fails on chain and is recorded Failed.
- G2. SIWS verification accepts the exact server text raw, or wrapped in the Solana off-chain message header (full version 0 layout only) when the client sends `signedMessage`. The wrapped text must equal the server built message character for character and the header must list exactly the signing address. Domain, nonce, expiry, purpose and address binding are unchanged. Lost wallet recovery stores the wrapped bytes so the completion check verifies the same bytes. Embedded wallet link proofs stay exact.
- G3/G4. No documented wallet replaces the blockhash, so a changed blockhash stays refused for payments (rule `blockhash`) and an external refund with a different blockhash goes to review. The refusal message says nothing was charged.
- G5. Every refusal logs `wallet_signing_refused` with the client supplied wallet name and platform (extension, in-app, deeplink, embedded; diagnostics only), the flow (direct, swap or jupiterz, with guest and invoice markers) and the failed rule. No keys, addresses, amounts or transaction data.
- G6. Refusals send nothing and say nothing was charged. A wallet reported signature is recorded and reconciled from chain, an on-chain failure is recorded Failed with a reason, and nothing is resubmitted or rebuilt.

## 7. Phantom repacks lookup tables (D-47)
- Observed in production logs (Phantom in-app browser, Convert SOL to USDC, router metis): rule `lookup_tables`, ordered 8 instructions, signed 10, signed programs started with ComputeBudget, ComputeBudget and the Associated Token Account program. Phantom recompiled the v0 message when it added instructions, so the table section and account packing differed even where instructions were unchanged.
- Fix: compare by effect after resolving tables to real addresses (server side RPC read), same safety bar. See D-47 and SECURITY.md.
- Not verified with a real Phantom transaction after the fix. Other wallets that recompile messages are covered by the same rule, but none was observed.

## 8. Phantom skips JupiterZ from the start (D-48)
- Finding: with D-45 alone the first Phantom Convert could be routed to JupiterZ, refused after signing, and only then re-routed. The `signingWallet` hint (catalog id, untrusted) lets the server request Phantom orders with `excludeRouters=jupiterz` up front. The post-failure exclusion remains as a fallback. No check, tolerance or verification changed. Not live tested.

## 9. Wallet detection at Review and a Send check (D-49)
- Finding: D-48 left a case (several extensions, none remembered) where Phantom could still get a JupiterZ order. Review now detects the wallet from already authorized accounts (no popup), the server falls back to the linked wallet name, and Send refuses to open Phantom for a `jupiterz` order. It requests a fresh order instead and waits for a second Send. No signing check, message comparison or tolerance changed. The signer address must still equal the verified wallet. Not live tested.
