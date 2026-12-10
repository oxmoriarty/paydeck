# Agent Handoff and Evidence Log


## Product identity

The application name is **Paydeck**. All agents must use this name consistently and preserve the approved brand and product requirements in the specification.

## Current project state

- This bundle is the approved specification baseline.
- No application repository, credentials, API plan, RPC provider, or live integration is assumed to exist.
- All implementation tasks begin as Not started in `TASKS.md`.
- Do not claim a provider integration or wallet flow has passed until evidence is recorded here.

## Current unresolved gates

See `DECISIONS.md` D-01 through D-10. The most important are:
- CoinGecko actual plan and endpoint availability.
- Free no-card Solana RPC provider.
- Current Jupiter receiver/execute schema and Mainnet proof.
- Default invoice settlement tolerance and rounding policy.
- Wallet compatibility tests.
- Reconciliation scheduling under free-tier constraints.

## Agent handoff template

For each handoff, record:

### Agent and stage
- Agent:
- Stage:
- Date/time (UTC):
- Branch and commit:
- Repository:

### Completed
- Tasks:
- Files changed:
- Tests run:
- Test results:

### Provider/tooling evidence
- CoinGecko MCP:
- CoinGecko Docs MCP:
- CoinGecko Agent Skill:
- CoinGecko API plan/endpoints:
- Jupiter API:
- RPC provider:
- Wallets/devices tested:

### Issues and risks
- Open blockers:
- Security findings:
- Known limitations:
- Decisions required:

### Next checkpoint
- Exact next task:
- Preconditions:
- Expected tests:
- Stop conditions:

## Mainnet evidence record

For each controlled test, record:
- date/time,
- wallet type and version (no private data),
- input mint,
- input amount,
- expected USDC recipient,
- output amount,
- transaction signature,
- finalized status,
- backend verification result,
- invoice state,
- ATA creation/rent behavior,
- issues.

Do not include seed phrases, private keys, SMTP credentials, API keys, session tokens, or unnecessary personal information.

## Change coordination

- Before starting, inspect current branch and commits.
- Commit locally after each successful task.
- Stop on failure.
- Push to `main` only after phase-wide verification.
- Record commit hashes and verification evidence.
- If another agent has changed the same area, reconcile before editing.
