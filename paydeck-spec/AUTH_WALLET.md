# Authentication and Wallet Ownership

## Signup

1. Client submits email/password to Supabase Auth.
2. Supabase sends verification email using configured Gmail SMTP.
3. User verifies email.
4. User selects unique username and account type.
5. User connects wallet.
6. Backend issues short-lived ownership challenge.
7. Wallet signs a domain-bound message.
8. Backend verifies signature, nonce, domain, expiry, and intended purpose.
9. Backend stores one verified wallet for the account.
10. User enters the application.

Do not let users bypass email verification by connecting a wallet.

## Username login

- Normalize username consistently.
- Resolve username to auth email only on the server.
- Use Supabase Auth to authenticate with resolved email and submitted password.
- Return generic errors that do not reveal whether the username exists.
- Apply IP/account rate limits and abuse detection.
- Never send the resolved email to the browser or logs.

## SIWS wallet login

- Only wallets already linked to an account may sign in.
- Generate cryptographically secure random nonce.
- Bind message to expected domain, URI, chain/network, issued-at, expiry, and nonce according to the current SIWS specification.
- Challenge is short-lived and single-use.
- Verify signature server-side against the wallet public key.
- Consume challenge atomically to prevent replay.
- Create a secure application session only after successful verification.
- Wallet login must not create a new profile or bypass verified email.

## Wallet connection and signing

Wallet connection alone is not proof of ownership. Require a signed challenge.
- Never request seed phrase or private key.
- Do not send unsigned transaction data to a wallet without a clear user action.
- Display transaction intent, recipient, output asset, fees, and amount before signing.
- Rebuild the quote if its validity window has elapsed.
- Reconnect and request a fresh order if disconnected before signing.
- If transaction was signed/submitted, continue reconciliation rather than treating disconnection as failure.

## Wallet replacement

Require:
- authenticated session,
- fresh proof of control of the current wallet where available,
- signed challenge from new wallet,
- uniqueness check,
- security notification,
- audit event.

If old wallet is inaccessible, provide a documented support/recovery process. Do not invent an admin recovery mechanism that bypasses ownership checks.

## Email delivery

Configure Supabase custom SMTP with Gmail credentials stored in provider settings/secrets. Verify signup and password-reset flows. Gmail account sending limits are a constraint. SMTP credentials must never appear in client bundles, logs, repository files, or `.env.example` values.
