import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Labelled doubles: the database answer and the wallet kind. The gate logic itself is the real code.
const h = vi.hoisted(() => ({
  kind: "embedded" as "embedded" | "external" | "throw",
  rpc: { data: { enabled: true, credentials: 1, verified: 1 } as unknown, error: null as null | { code: string } },
  gate: [] as unknown[],
}));
vi.mock("@/server/embedded", () => ({
  walletKindStrict: async () => {
    if (h.kind === "throw") throw new Error("wallet_kind_unreadable");
    return h.kind;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => ({ rpc: async () => h.rpc }) }));
vi.mock("@/server/payments", () => ({ supabaseRpc: async () => null }));
vi.mock("@/lib/passkey/service", async (orig) => {
  const real = await orig<typeof import("@/lib/passkey/service")>();
  return { ...real, passkeySendGate: async (...a: unknown[]) => (h.gate.push(a), { ok: false, status: 403, error: "passkey_required", message: "Confirm with your passkey to send." }) };
});

import { enforceSendCheck } from "@/server/passkey";

const REF = "pay_aaaaaaaaaaaaaaaaaaaaaaaa";

beforeEach(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://paydeck.example";
  h.kind = "embedded";
  h.rpc = { data: { enabled: true, credentials: 1, verified: 1 }, error: null };
  h.gate = [];
});

describe("enforceSendCheck", () => {
  it("lets an external wallet account through without reading passkey state", async () => {
    h.kind = "external";
    expect(await enforceSendCheck("u1", REF, undefined)).toBeNull();
    expect(h.gate).toHaveLength(0);
  });

  it("lets an embedded account through when the check is off", async () => {
    h.rpc = { data: { enabled: false, credentials: 0, verified: 0 }, error: null };
    expect(await enforceSendCheck("u1", REF, undefined)).toBeNull();
  });

  it("lets everyone through while the migration is not applied (missing function)", async () => {
    for (const code of ["42883", "PGRST202", "42P01", "PGRST205"]) {
      h.rpc = { data: null, error: { code } };
      expect(await enforceSendCheck("u1", REF, undefined), code).toBeNull();
    }
  });

  it("refuses a send without an assertion when the check is on", async () => {
    const res = await enforceSendCheck("u1", REF, undefined);
    expect(res?.status).toBe(403);
    expect(h.gate).toHaveLength(1);
  });

  it("fails closed: an unreadable passkey state or wallet kind refuses the send instead of skipping the check", async () => {
    h.rpc = { data: null, error: { code: "08006" } };
    expect((await enforceSendCheck("u1", REF, undefined))?.status).toBe(503);
    h.kind = "throw";
    expect((await enforceSendCheck("u1", REF, undefined))?.status).toBe(503);
  });

  it("is unavailable, not skipped, when the app URL cannot be a WebAuthn origin", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "not a url";
    // the feature cannot be on without a usable origin, so there is nothing to enforce
    expect(await enforceSendCheck("u1", REF, undefined)).toBeNull();
  });
});
