# Agent Operating Instructions


## Product identity

- The product name is **Paydeck**. Use this name consistently in the application, public landing page, page titles, metadata, documentation, and user-facing brand references.
- Do not rename the product or introduce alternate product names without explicit approval.
- Preserve the approved visual identity in `DESIGN_SYSTEM.md`; the product name does not change the approved color palette or technical scope.

These instructions apply to Kiro, Antigravity, Codex, and any future coding agent. This file is the durable source of agent workflow rules; do not rely on conversation history.

## Non-negotiable product boundaries

- The application is non-custodial. Never request, store, log, transmit, or expose wallet private keys or seed phrases.
- Solana Mainnet is the target network.
- Do not create a custom Solana program.
- Do not add Solana Pay in v1 beyond the scanner reading transfer requests (revised by user decision, D-37). The app uses its own username-based QR codes and invoice/payment links.
- CoinGecko is the exclusive source of token discovery, prices, liquidity, volume, market history, on-chain market/pool data, and market intelligence.
- Jupiter is used exclusively to construct and execute swap routes. Never use Jupiter as a token discovery, pricing, liquidity, volume, metadata, or market-data fallback.
- Solana RPC is for on-chain account/mint/program inspection, balances, transaction retrieval, and independent verification. Never use RPC as a market-data source.
- Merchants receive USDC directly into their connected wallet.
- One invoice is paid by one successful transaction. No partial-payment aggregation or top-ups.
- Never mark an invoice Paid based only on client state, wallet UI, a Jupiter response, or a submitted signature. Backend verification is mandatory.
- No manual invoice settlement, bank transfer, or bank-account functionality.
- No anonymous local CSV drafts. Users must authenticate before accessing app features, except guest invoice checkout.
- Do not add unapproved paid services, card-required free tiers, paid APIs, or subscriptions. Real chain fees, swap costs, and ATA rent are unavoidable and must be disclosed.
- Do not fabricate provider access, test results, credentials, endpoint support, or wallet compatibility.

## Agent responsibilities

### Kiro — primary implementation owner
- Build the complete working application, including functional UI and real integrations.
- Follow the approved architecture and contracts.
- Implement task-level checkpoints and tests.
- Do not substitute mock-data screens for real integrations.
- Maintain the documentation and update implementation status.

### Antigravity — independent verification and assigned fixes
- Independently inspect the implementation, integrations, security, and payment flows.
- Reproduce issues and document evidence.
- Implement only specifically assigned fixes.
- Do not rewrite working features or replace architecture without approval.
- Prioritize payment correctness, access control, transaction verification, and edge cases.

### Codex — UI/UX redesign and polish
- Work on the actual functional application, not static mockups or a parallel prototype.
- May modify presentation components, styling, layouts, frontend interactions, responsive behavior, accessibility, and visual assets.
- Must not independently change database schema, payment execution, transaction verification, or backend API contracts. Obtain approval before any such change.
- Preserve existing functionality and integration behavior.
- Follow `DESIGN_SYSTEM.md` and `UI_UX_SPECIFICATION.md` as mandatory requirements.

### Kiro + Antigravity — final release
- Run full regression, security review, payment-flow verification, and release checks.
- Resolve or explicitly document blockers before release.

## Development workflow

1. Work in spec-driven phases.
2. Prefer one comprehensive implementation prompt per phase when the phase can be completed safely.
3. Retain task-level checkpoints inside each phase.
4. After each successful task, create a local commit. The agent chooses the commit message.
5. If any task fails, stop immediately. Do not continue to later tasks or hide the failure.
6. Push accumulated phase commits to `main` only after the entire phase and its phase-wide verification pass.
7. Do not push a partially verified phase.
8. At phase end, update `TASKS.md`, `CHANGELOG.md`, and `HANDOFF.md`.
9. Keep changes scoped. Do not perform unrelated refactors.
10. Never overwrite another agent's work without inspecting it and reconciling the shared repository state.

## Required working method

- Read the relevant specification files before changing code.
- Inspect the current repository, branch, tests, and existing implementation before assuming a task is unstarted.
- Use official provider documentation for integration decisions.
- Record provider documentation links and the date checked.
- If official documentation conflicts with this specification, stop and document the conflict. Do not silently choose.
- If an implementation choice is not specified, record the options, recommendation, risks, and approval needed in `DECISIONS.md`.
- Never invent API parameters, response fields, wallet support, or service limits.
- Keep secrets in server-side environment variables. Never commit `.env` files.
- Add tests for business rules and security-sensitive paths.
- Use realistic test fixtures only in test environments and label them clearly.

## CoinGecko tooling requirement

Before implementing CoinGecko integrations, each agent must consult `COINGECKO_AI_TOOLING.md` and set up the applicable official CoinGecko MCP server, Docs MCP, and Agent Skill where supported by that agent. Tooling is for development assistance only. The production application must call official CoinGecko API endpoints directly and must not depend on an agent, MCP server, or skill at runtime.

## UI quality gate

The public landing page is the first page visitors see. It must explain the product quickly, use clear CTAs, and show polished, realistic product interface mockups. The entire product must follow the approved visual system. Generic crypto dashboard templates, generic AI-generated layouts, filler copy, and unnecessary UI content are not acceptable.

## Definition of done for a task

- Acceptance criteria are met.
- Relevant automated tests pass.
- No new type, lint, build, or security regression is introduced.
- UI states are implemented where relevant.
- Documentation is updated where behavior or contracts changed.
- The task is committed locally.
- The agent reports files changed, tests run, results, known issues, and next checkpoint.

## Definition of done for a phase

- All phase tasks are complete.
- Phase-wide verification passes.
- No unresolved critical/high-severity issue remains.
- Documentation and handoff are current.
- Only then may phase commits be pushed to `main`.
