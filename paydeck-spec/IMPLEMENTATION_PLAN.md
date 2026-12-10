# Implementation Phases and Checkpoints

This sequence is designed around the approved three-agent workflow and the 15 December 2026 deadline. The implementation team must inspect the repository before treating any task as incomplete. Re-plan if actual progress or provider verification changes the critical path.

## Phase 0 — Provider and repository readiness

**Owner:** Kiro, with user approval for provider choices.

Tasks:
- Create/select repository; preserve this specification.
- Verify Node/runtime and package compatibility.
- Set up CoinGecko MCP, Docs MCP, Agent Skill for each agent where supported.
- Verify actual CoinGecko API plan and required endpoint access.
- Select free no-card Solana RPC provider and fallback if available.
- Verify current Jupiter V2 API schema, receiver support, and rate limits.
- Confirm canonical Solana USDC mint and program.
- Confirm Gmail SMTP delivery.
- Record unresolved gates in `DECISIONS.md`.

Gate: no implementation proceeds on assumptions about paid access or undocumented API behavior.

## Phase 1 — Foundation, identity, and security

**Owner:** Kiro.

Tasks:
- Initialize Next.js/React/TypeScript/Tailwind/Lucide.
- Configure Supabase Auth and database migrations.
- Implement profiles, usernames, account types, wallets, and RLS.
- Implement email/password signup, verification, reset, username login.
- Implement wallet challenge and SIWS verification.
- Build five-step onboarding and basic functional UI.
- Add audit events, rate limiting, validation, and tests.

Gate: auth, wallet ownership, RLS, and onboarding tests pass. No account access without required verification.

## Phase 2 — CoinGecko data and token eligibility

**Owner:** Kiro.

Tasks:
- Build server-side CoinGecko adapter.
- Implement token discovery and mint mapping.
- Implement caching, freshness, rate limits, validation, and error states.
- Implement liquidity/volume thresholds and amount-aware eligibility.
- Implement Token-2022 extension inspection and compatibility policy.
- Add eligibility tests and UI selector.

Gate: no market-data fallback; all rejection cases tested; actual plan access documented.

## Phase 3 — Jupiter execution and independent verification

**Owner:** Kiro; Antigravity reviews security/payment correctness.

Tasks:
- Implement Jupiter `/order` and `/execute` adapters.
- Implement recipient `receiver` flow.
- Implement quote and fee transparency.
- Implement ATA existence/rent handling.
- Implement payment state machine and idempotency.
- Implement RPC verification at finalized commitment.
- Implement recovery/reconciliation behavior.
- Conduct low-value Mainnet proof with Phantom and Solflare.

Gate: successful controlled Mainnet payment verified independently end-to-end. Do not claim live support before this.

## Phase 4 — Username payments, requests, QR, invoices, guest checkout

**Owner:** Kiro.

Tasks:
- Implement username recipient resolution.
- Implement Personal/Personal, Personal/Merchant, Merchant/Personal, Merchant/Merchant payments.
- Implement payment requests and expiry.
- Implement permanent receive QR.
- Implement merchant profiles and invoice creation.
- Implement invoice links and invoice-specific QR.
- Implement guest invoice checkout.
- Implement one-transaction invoice consumption and Underpaid behavior.
- Implement merchant sales dashboard and payment receipts.

Gate: end-to-end tests for all roles, guest boundaries, invoice expiry, underpayment, overpayment, and concurrency.

## Phase 5 — Refunds, polish, and operational hardening

**Owner:** Kiro.

Tasks:
- Implement merchant-initiated full/partial refunds as new USDC transactions.
- Implement refund verification and limits.
- Complete responsive UI states.
- Add monitoring, safe logs, provider error handling, and reconciliation.
- Complete landing page with accurate mockups and CTA flows.
- Complete deployment configuration and documentation.

Gate: full test suite, no critical/high security findings, provider limitations documented.

## Phase 6 — Independent verification

**Owner:** Antigravity.

Tasks:
- Audit architecture against this specification.
- Review RLS and server/client trust boundaries.
- Review SIWS and username enumeration.
- Review CoinGecko exclusivity and freshness.
- Review Token-2022 checks.
- Review Jupiter receiver flow and fee display.
- Attempt duplicate/replay/race/failure scenarios.
- Verify actual chain settlement independently.
- Implement only specifically assigned fixes.

Gate: findings classified, critical/high findings resolved, evidence recorded.

## Phase 7 — UI redesign and polish

**Owner:** Codex (UI-only boundary).

Tasks:
- Inspect actual working application.
- Redesign landing page and all key screens using `DESIGN_SYSTEM.md`.
- Improve typography, spacing, layout, navigation, forms, dashboard, tables, receipts, QR and mobile behavior.
- Add accessible focus, touch targets, status feedback, loading and empty states.
- Create/refine product mockups using actual interface patterns.
- Do not alter DB, payment execution, verification, or API contracts without approval.

Gate: visual QA and end-to-end regression pass; no functionality regression.

## Phase 8 — Final regression and release

**Owners:** Kiro + Antigravity.

Tasks:
- Run full unit/integration/e2e suite.
- Test mandatory wallets on desktop/mobile.
- Verify Mainnet payment and refund flow as safely feasible.
- Review environment variables and secret exposure.
- Verify Vercel/Supabase plan and terms.
- Confirm landing page, signup, login, invoice guest checkout, and responsive layouts.
- Update README, CHANGELOG, TASKS, HANDOFF.
- Deploy and smoke-test.

Gate: release checklist complete; blockers explicitly documented.

## Per-task and per-phase workflow

- One comprehensive prompt per phase where safe.
- Keep task-level checkpoints.
- Local commit after each successful task.
- Stop immediately on any failed task.
- Push accumulated commits to `main` only after whole phase and phase-wide verification pass.
- Agent chooses commit messages.
