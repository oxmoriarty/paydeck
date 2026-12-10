# Token-2022 Extension Detection and Compatibility Verification

## Principle

The application must inspect the mint's owning token program and Token-2022 extensions before treating a token as eligible. Do not claim universal Token-2022 support.

CoinGecko remains the exclusive source for market data. Solana RPC is used only to inspect on-chain mint/program state and extensions. Jupiter route availability is an execution feasibility check, not market intelligence.

## Compatibility policy

| Token type / extension | Initial policy |
|---|---|
| Standard SPL Token | Support subject to market and route checks |
| Token-2022 metadata-only extension | May support if all checks pass and Jupiter route executes |
| Transfer fee | Support only if fees and actual net output are correctly accounted for and tested |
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
