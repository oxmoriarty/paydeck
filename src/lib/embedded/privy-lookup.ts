/**
 * Server side check that a Solana address is an embedded wallet Privy created for a given Paydeck account.
 *
 * Privy is configured with Paydeck's Supabase auth as the JWT identity provider and the JWT ID claim is `sub`,
 * which is the Paydeck user id. So the Privy user for an account is found by its custom auth id with the REST
 * endpoint "Lookup user by custom auth ID" (POST /v1/users/custom_auth/id, app id and app secret as Basic auth).
 * Its linked accounts list the embedded wallets. A wallet address is accepted only if it is listed there as a
 * Solana wallet created by Privy (wallet_client privy, connector_type embedded). A claim from the browser alone
 * is never enough. The same address must also be proven by a signature (the normal challenge) so that the
 * stored address is one the account can sign with.
 */
export const PRIVY_API_BASE = "https://api.privy.io";

export type PrivyLookupConfig = { appId: string; appSecret: string };
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type LookupResult = { ok: true; addresses: string[] } | { ok: false; reason: "unavailable" | "no_user" };

/** Picks the Solana embedded wallet addresses from a Privy user object. Anything unexpected is ignored. */
export function embeddedSolanaAddresses(user: unknown): string[] {
  const accounts = (user as { linked_accounts?: unknown } | null)?.linked_accounts;
  if (!Array.isArray(accounts)) return [];
  const out: string[] = [];
  for (const a of accounts as Array<Record<string, unknown>>) {
    if (
      a &&
      a.type === "wallet" &&
      a.chain_type === "solana" &&
      a.wallet_client === "privy" &&
      a.connector_type === "embedded" &&
      typeof a.address === "string"
    ) {
      out.push(a.address);
    }
  }
  return out;
}

export async function lookupEmbeddedWallets(cfg: PrivyLookupConfig, customUserId: string, fetchImpl: Fetch = (u, i) => fetch(u, i)): Promise<LookupResult> {
  let res: Response;
  try {
    res = await fetchImpl(`${PRIVY_API_BASE}/v1/users/custom_auth/id`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.appId}:${cfg.appSecret}`).toString("base64")}`,
        "privy-app-id": cfg.appId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ custom_user_id: customUserId }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (res.status === 404) return { ok: false, reason: "no_user" };
  if (!res.ok) return { ok: false, reason: "unavailable" };
  const body = await res.json().catch(() => null);
  return { ok: true, addresses: embeddedSolanaAddresses(body) };
}

export type OwnershipResult = "owned" | "not_owned" | "unavailable";

export async function privyOwnsAddress(cfg: PrivyLookupConfig, customUserId: string, address: string, fetchImpl?: Fetch): Promise<OwnershipResult> {
  const r = await lookupEmbeddedWallets(cfg, customUserId, fetchImpl);
  if (!r.ok) return r.reason === "no_user" ? "not_owned" : "unavailable";
  return r.addresses.includes(address) ? "owned" : "not_owned";
}
