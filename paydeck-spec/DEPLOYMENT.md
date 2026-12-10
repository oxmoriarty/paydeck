# Deployment and Environment Configuration

## Deployment target

- Vercel for the initial hackathon deployment.
- Supabase Free for Auth and PostgreSQL.
- Gmail SMTP for Supabase Auth emails.
- Mainnet Solana.
- No paid API/service or card-required tier may be introduced without explicit approval.

Vercel Hobby plan terms may restrict commercial usage. Treat this as the approved hackathon deployment target, not a blanket production commercial hosting recommendation. Verify current terms.

## Environment variables

Create `.env.example` with names and safe placeholders only. Never commit real values.

```dotenv
# Public application
NEXT_PUBLIC_APP_URL=
NEXT_PUBLIC_SOLANA_NETWORK=mainnet-beta
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=

# Server-only Supabase
SUPABASE_SERVICE_ROLE_KEY=

# CoinGecko server-only
COINGECKO_API_KEY=
COINGECKO_API_BASE_URL=

# Jupiter server-only
JUPITER_API_KEY=
JUPITER_API_BASE_URL=

# Solana RPC server-only
SOLANA_RPC_URL=
SOLANA_RPC_FALLBACK_URL=

# Payment configuration
SOLANA_USDC_MINT=
SOLANA_USDC_TOKEN_PROGRAM=
PAYMENT_ORDER_EXPIRY_SECONDS=

# Security
SIWS_DOMAIN=
SIWS_URI=
APP_ENCRYPTION_SECRET=
RATE_LIMIT_SECRET=
```

Use only variables actually required by the chosen implementation. Do not expose server-only variables through `NEXT_PUBLIC_`. Avoid introducing encryption secrets unless the implementation has a concrete use for them.

## Setup checklist

1. Create Supabase project.
2. Configure email/password auth and verification.
3. Configure Gmail custom SMTP and test delivery.
4. Apply database migrations.
5. Verify RLS.
6. Obtain CoinGecko access under an approved no-cost plan and verify endpoints.
7. Obtain Jupiter access under an approved free/no-card option if required.
8. Select and verify free no-card RPC provider.
9. Configure Vercel environment variables.
10. Deploy preview and run smoke tests.
11. Configure production URL/domain and SIWS domain binding.
12. Run controlled Mainnet payment verification.
13. Recheck all provider limits and plan terms.

## Operations

- Monitor API 429s, stale CoinGecko data, failed orders, and RPC errors.
- Alert on payments stuck in Submitted/Confirming/Requires Review.
- Never log secrets or private transaction payloads.
- Back up database according to available plan capability; verify restore procedure.
- Document Supabase inactivity pause behavior and operational recovery.
