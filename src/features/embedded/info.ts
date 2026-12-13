export type EmbeddedInfo =
  | { enabled: false }
  | { enabled: true; publishableKey: string; shieldPublishableKey: string; cluster: "mainnet-beta" | "devnet"; browserRpcUrl: string; kind: "external" | "embedded"; passkeyCheck: boolean | null };

let cached: Promise<EmbeddedInfo> | null = null;

const OFF: EmbeddedInfo = { enabled: false };

/** Asks the server once per page load. Any failure means disabled: nothing Openfort related is then shown or loaded. */
export function fetchEmbeddedInfo(force = false): Promise<EmbeddedInfo> {
  if (!cached || force) {
    cached = fetch("/api/wallet/embedded/info", { cache: "no-store" })
      .then(async (res): Promise<EmbeddedInfo> => {
        if (!res.ok) return OFF;
        const d = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!d || d.enabled !== true) return OFF;
        if (typeof d.publishableKey !== "string" || typeof d.shieldPublishableKey !== "string" || typeof d.browserRpcUrl !== "string") return OFF;
        return {
          enabled: true,
          publishableKey: d.publishableKey,
          shieldPublishableKey: d.shieldPublishableKey,
          cluster: d.cluster === "devnet" ? "devnet" : "mainnet-beta",
          browserRpcUrl: d.browserRpcUrl,
          kind: d.kind === "embedded" ? "embedded" : "external",
          // true: ask for the Paydeck passkey before signing. false: not on. null: could not be read (the server decides).
          passkeyCheck: d.passkeyCheck === true ? true : d.passkeyCheck === null ? null : false,
        };
      })
      .catch(() => OFF);
  }
  return cached;
}
