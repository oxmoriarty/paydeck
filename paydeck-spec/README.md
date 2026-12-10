# Paydeck — Product & Engineering Specification

**Status:** Approved specification baseline  
**Prepared:** 10 December 2026  
**Network:** Solana Mainnet  
**Deployment target:** Vercel (hackathon deployment; verify applicable platform terms)  
**Backend:** Supabase Auth + PostgreSQL + Row Level Security

## Product identity

**Product name:** Paydeck

Paydeck is the official product name used throughout this specification. The name is a brand identity, not a claim that the product is limited to any particular payment method or blockchain feature.

## Purpose

This repository is the complete handoff package for building a non-custodial Solana payment application. It is designed to be independent of any particular coding agent or chat history. Kiro, Antigravity, and Codex must be able to understand the product, decisions, implementation sequence, constraints, and verification requirements from these files alone.

## Product summary

The app lets people and merchants send and receive payments on Solana using eligible tokens they hold. Merchants create invoices denominated in NGN, USD, or EUR. Customers may pay with any eligible supported token. The payment is routed through Jupiter and the merchant receives USDC directly into their connected wallet. Users can also pay one another by username, create payment requests, and use app-generated QR codes and payment links.

The application is non-custodial. Users connect external Solana wallets and sign transactions themselves. The application never holds or controls private keys.

## Read this first

1. `AGENTS.md` — rules for all coding agents and the multi-agent workflow.
2. `PRODUCT_REQUIREMENTS.md` — product scope and functional requirements.
3. `ARCHITECTURE.md` — system boundaries and technology choices.
4. `DECISIONS.md` — approved decisions and explicitly unresolved gates.
5. `PAYMENT_FLOWS.md` — payment lifecycle and settlement rules.
6. `DATABASE.md` and `SECURITY.md` — persistence, access control, and security.
7. `API_CONTRACTS.md` — backend interface expectations.
8. `UI_UX_SPECIFICATION.md` and `DESIGN_SYSTEM.md` — interface and brand requirements.
9. `IMPLEMENTATION_PLAN.md` — phases, checkpoints, and acceptance gates.
10. `COINGECKO_AI_TOOLING.md` — mandatory agent-side CoinGecko tooling setup.

## Important implementation principle

Build real integrations and real application flows. Do not present mock balances, fabricated token data, simulated payment success, or fake transaction histories as real functionality. Test fixtures may be used in automated tests and clearly labelled development environments only.

## Verification gates

Some provider-specific facts must be verified during implementation because access and free-tier terms can change. These include CoinGecko plan/endpoint availability, a no-card free Solana RPC provider, wallet compatibility, and a low-value successful Mainnet payment. Record the evidence and configuration in `HANDOFF.md`; do not silently assume success.

## Repository setup

This package is a specification bundle, not an initialized application repository. The implementing team must create or select the application repository and preserve these documents in its root. No repository name, credentials, provider account, or API plan is assumed.
