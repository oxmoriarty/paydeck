# Token-2022 Extension Detection and Compatibility Verification

## Principle

The application must inspect the mint's owning token program and Token-2022 extensions before treating a token as eligible. Do not claim universal Token-2022 support.

CoinGecko remains the exclusive source for market data. Solana RPC is used only to inspect on-chain mint/program state and extensions. Jupiter route availability is an execution feasibility check, not market intelligence.

## Compatibility policy

| Token type / extension | Initial policy |
|---|---|
| Standard SPL Token | Support subject to market and route checks |
| Token-2022 metadata-only extension | May support if all checks pass and Jupiter route executes |
| Transfer fee | Rejected as unsupported by default. Supported only when `TOKEN_2022_TRANSFER_FEE_SUPPORT=true`, see "Transfer fee flag (approved decisions)". Unreadable fee config is always rejected. NOT tested against a live route. |
| Transfer hook | Exclude initially unless fully implemented, audited, and tested end-to-end |
| Confidential transfer | Exclude initially |
| Non-transferable | Reject |
| Unsupported or unrecognized extension | Reject |
| Frozen/unusable relevant token account | Reject or require resolution before payment |

## Required checks

- Identify mint owner program: classic Token Program or Token-2022 Program.
- Parse mint account using a maintained, documented Solana library.
- Enumerate all extensions.
- Validate extension-specific behavior and compatibility.
- Inspect payer token account state where relevant.
- Confirm route can execute.
- Recheck at payment time.
- Record compatibility result and rejection reason.
- Do not trust token symbol/name as proof of program or extension behavior.

## Transfer-fee accounting

If supporting transfer-fee tokens:
- account for configured fee basis points and maximum fee,
- distinguish gross input from net amount received by the swap route,
- verify whether Jupiter route construction accounts for the fee,
- verify actual on-chain transfer and output,
- do not display an inaccurate guaranteed amount,
- add tests for fee changes and edge cases.

If this cannot be reliably implemented and verified, reject transfer-fee tokens in v1.

## Official references

- Token extensions: https://solana.com/developers/docs/tokens/extensions
- Transfer hook integration: https://solana.com/developers/docs/tokens/extensions/transfer-hook-integration
- Transfer fees: https://solana.com/developers/docs/tokens/extensions/transfer-fees

Verify current documentation and maintained SDK support before implementation.

## Implemented behavior (checkpoint 3, 2026-12-29)
`inspectMint` (src/lib/solana/mint-policy.ts) classifies the mint owner program and every extension:
- Standard SPL Token: accepted. Token-2022 with only `metadataPointer` and `tokenMetadata`: accepted (the payment still needs an executable route).
- `transferHook`: rejected (`EXT_TRANSFER_HOOK`). `confidentialTransferMint` and `confidentialTransferFeeConfig`: rejected. `nonTransferable`: rejected. Any other or unknown extension: rejected (`EXT_UNSUPPORTED`).
- `transferFeeConfig`: the fee schedule is read (basis points 0 to 10,000, maximum fee), taking the larger of the older and newer schedule. The payment is accepted only when a settlement minimum is known and the route output scaled to the net input (input minus ceil fee capped at the maximum) still meets it. Otherwise `SETTLEMENT_NOT_MET`. A fee config that cannot be parsed is rejected (`EXT_TRANSFER_FEE`). The scaling is a conservative proxy: whether Jupiter quotes on the gross or the net amount has NOT been verified against a live route, so transfer fee tokens must not be advertised as supported until a live transfer is tested.
- Frozen token accounts: their balance is shown separately and never counted as spendable. A payment that needs frozen funds is rejected (`INSUFFICIENT_BALANCE` and `ACCOUNT_FROZEN`).
- Portfolio visibility is separate: a held and valued Token-2022 token with an unsupported extension stays listed but disabled with the reason.
Tests: `tests/unit/payment-eligibility.test.ts` (extension matrix, fee boundaries), `tests/unit/market-eligibility.test.ts`.

## Transfer fee flag (approved decisions, D-26)
- Setting: `TOKEN_2022_TRANSFER_FEE_SUPPORT`, `true` or `false`, unset or empty means `false`, any other value is a configuration error (`npm run config:check` reports it).
- Off (default): any mint with `transferFeeConfig` is unsupported everywhere (`EXT_TRANSFER_FEE`). This replaces the conditional acceptance described under checkpoint 3 as the default behavior.
- On: the fee is read from the mint, the higher of the old and new schedule is used when the change is at most one epoch away, capped at the maximum fee. The fee is added on top of the amount sent (gross amount) so the intended amount reaches the swap, and it is shown as a separate row. Invoice sizing scales the quote output by `(gross - fee) / gross`.
- Open question: whether Jupiter's quote already includes the fee. If it does, the add-on makes the payer cover the fee twice. Do not turn the flag on until MAINNET_ACCEPTANCE.md step Q passes. If the quote already includes it for a token, that token must skip the add-on, which needs a code follow-up (only the single flag exists, no per token switch).
- Tests: `tests/unit/transfer-fee.test.ts`, `tests/integration/direct-usdc-and-fee-tokens.test.ts`.
