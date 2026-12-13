export type EmbeddedInfo = { enabled: false } | { enabled: true; appId: string; solanaRpcUrl: string; kind: "external" | "embedded" };

let cached: Promise<EmbeddedInfo> | null = null;

/** Asks the server once per page load. Any failure means disabled: nothing Privy related is then shown or loaded. */
export function fetchEmbeddedInfo(force = false): Promise<EmbeddedInfo> {
  if (!cached || force) {
    cached = fetch("/api/wallet/embedded/info", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return { enabled: false } as EmbeddedInfo;
        const data = (await res.json().catch(() => null)) as Partial<EmbeddedInfo> | null;
        if (!data || data.enabled !== true) return { enabled: false } as EmbeddedInfo;
        const d = data as { appId?: unknown; solanaRpcUrl?: unknown; kind?: unknown };
        if (typeof d.appId !== "string" || typeof d.solanaRpcUrl !== "string") return { enabled: false } as EmbeddedInfo;
        return { enabled: true, appId: d.appId, solanaRpcUrl: d.solanaRpcUrl, kind: d.kind === "embedded" ? "embedded" : "external" } as EmbeddedInfo;
      })
      .catch(() => ({ enabled: false }) as EmbeddedInfo);
  }
  return cached;
}
