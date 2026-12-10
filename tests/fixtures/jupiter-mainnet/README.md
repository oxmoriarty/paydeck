# Jupiter mainnet fixtures

Three classes of transaction data are kept apart on purpose. Tests and docs name the class every time.

| Class | Where | What it is | Proves Paydeck compliance |
| --- | --- | --- | --- |
| Synthetic | `tests/fixtures/solana.ts`, used by `tests/unit/jupiter-synthetic-coverage.test.ts` and the other verifier tests | Hand built transactions in the documented RPC `jsonParsed` shape. Not real chain data. | No. They test decision rules only. |
| Public historical Jupiter | `public-historical/` | Real finalized Jupiter v6 transactions that strangers executed on Solana mainnet, saved from the public RPC. Described in `public-historical/manifest.json`. | No. Nobody paid a Paydeck recipient in these. They show that the parser and verifier handle real transaction shapes. |
| Paydeck acceptance | `paydeck-acceptance/` | Transactions produced by the real Paydeck flow with a real wallet during the manual acceptance run in `paydeck-spec/MAINNET_ACCEPTANCE.md`. | Yes, once captured. **Empty today. No Paydeck mainnet acceptance has been performed.** |

Never move a file between classes, and never describe a public historical fixture as a Paydeck payment.

## Public historical fixtures

* Source: public Solana mainnet RPC `https://api.mainnet-beta.solana.com`, no credentials.
* Method: `getTransaction` with `encoding: jsonParsed`, `commitment: finalized`, `maxSupportedTransactionVersion: 0`.
* Discovery: `getSignaturesForAddress` on the Jupiter aggregator v6 program `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`.
* Fetched: 2026-12-10.
* Sanitizing: the data is public. Only `meta.logMessages` and `meta.rewards` were removed because the verifier does not read them. Nothing else was edited.
* Version 1 transactions were seen in the same feed. The RPC rejects them with error `-32015` at `maxSupportedTransactionVersion: 0`, so none are stored. Paydeck treats that error as "verification unavailable", never as a failure and never as Paid (covered synthetically).
* A fixture of a SOL input paying USDC to a recipient's associated token account, and a fixture with creation of the USDC account itself, were not found in the sampled slice. See the limits in `paydeck-spec/TESTING.md`. Those patterns are covered by synthetic tests only.

## Capturing another public transaction

```
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d \
 '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":["<SIGNATURE>",{"encoding":"jsonParsed","commitment":"finalized","maxSupportedTransactionVersion":0}]}'
```

Save the `result` object, remove `meta.logMessages` and `meta.rewards`, add an entry to `manifest.json`. The public RPC rate limits aggressively (HTTP 429), so space requests out.

## Capturing a Paydeck acceptance transaction

Follow `paydeck-spec/MAINNET_ACCEPTANCE.md`. After a real payment is Paid, fetch its finalized transaction with the command above, save it as `paydeck-acceptance/<case>.json`, and record the payment reference, invoice reference, expected recipient wallet and expected amounts beside it. Do not commit anything that contains secrets. Wallet addresses and signatures are public chain data.
