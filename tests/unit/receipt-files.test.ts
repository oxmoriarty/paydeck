import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReceiptView } from "@/lib/invoices/types";

vi.mock("server-only", () => ({}));
const state = {
  user: null as { id: string } | null,
  receipt: null as ReceiptView | null,
  allow: true,
  hits: [] as string[],
  logoUrl: null as string | null,
};
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/invoices", () => ({ invoiceStore: () => ({ receipt: async () => state.receipt }) }));
vi.mock("@/server/payments", () => ({ usdcMint: () => "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }));
vi.mock("@/server/market", () => ({
  tokenIdentities: async () => new Map(),
  mintDecimals: async () => new Map(),
  usdcLogoUrl: async () => state.logoUrl,
}));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ RATE_LIMIT_SECRET: "x".repeat(32) }) }));
vi.mock("@/server/services/rate-limit-store", () => ({
  rateLimitStore: () => ({
    hit: async (key: string) => {
      state.hits.push(key);
      return state.allow;
    },
  }),
}));

import { GET as getImage } from "@/app/receipt/[reference]/image/route";
import { GET as getPdf } from "@/app/receipt/[reference]/pdf/route";
import { clearReceiptLogoCache } from "@/server/receipt/logo";
import { fontHasGlyph } from "@/lib/receipt/font-glyphs";
import { zigzagPoints } from "@/lib/receipt/zigzag";

const REF = "pay_" + "a".repeat(24);
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function receipt(over: Partial<ReceiptView["payment"]> = {}): ReceiptView {
  return {
    payment: {
      reference: REF,
      payment_status: "confirmed",
      verification_status: "verified",
      payer_user_id: "payer",
      recipient_user_id: "merchant",
      payer_wallet_address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
      recipient_wallet_address: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
      input_mint: USDC,
      input_amount_base_units: "12400000",
      output_usdc_value: "12400000",
      output_mint: USDC,
      transaction_signature: "5".repeat(88),
      created_at: "2026-10-26T06:00:00Z",
      submitted_at: null,
      finalized_at: "2026-10-26T06:03:00Z",
      failure_code: null,
      ...over,
    },
    payer_username: "ada",
    recipient_username: null,
    recipient_business_name: "Shop \u20A6 Ltd",
    invoice: null,
  };
}

const call = (route: typeof getImage, ref = REF) => route(new Request("https://paydeck.test/x", { headers: { "x-forwarded-for": "1.2.3.4" } }), { params: Promise.resolve({ reference: ref }) });

beforeEach(() => {
  state.user = null;
  state.receipt = receipt();
  state.allow = true;
  state.hits = [];
  state.logoUrl = null;
  clearReceiptLogoCache();
});

describe("receipt PNG logo", () => {
  const RED = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeUlEQVR4nO3PQQkAMAzAwCqpf1ETMxF7HINABFzm7H7dcEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFj13PLIEAOXyUUwAAAABJRU5ErkJggg==";
  afterEach(() => vi.unstubAllGlobals());
  const render = async () => {
    state.user = { id: "merchant" };
    return Buffer.from(await (await call(getImage)).arrayBuffer());
  };
  it("draws the fetched logo instead of the letter badge and falls back when the fetch fails", async () => {
    state.logoUrl = "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png";
    // ImageResponse loads its own wasm through global fetch, so only the logo host is stubbed.
    const real = globalThis.fetch;
    const f = vi.fn(async () => new Response(Buffer.from(RED, "base64"), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("coingecko") ? f() : real(input, init)));
    const withLogo = await render();
    expect(f).toHaveBeenCalledTimes(1);
    clearReceiptLogoCache();
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("coingecko")) throw new Error("down");
      return real(input, init);
    });
    const letter = await render();
    expect(letter.length).toBeGreaterThan(1000);
    expect(withLogo.equals(letter)).toBe(false);
    if (process.env.RECEIPT_DUMP) {
      writeFileSync(path.join(process.env.RECEIPT_DUMP, "logo.png"), withLogo);
      writeFileSync(path.join(process.env.RECEIPT_DUMP, "letter.png"), letter);
    }
  });
});

describe.each([
  ["image", getImage, "image/png", `paydeck-receipt-${REF}.png`],
  ["pdf", getPdf, "application/pdf", `paydeck-receipt-${REF}.pdf`],
] as const)("receipt %s route", (_name, route, type, file) => {
  it("serves a participant with private no-store headers and the file name", async () => {
    state.user = { id: "merchant" };
    const res = await call(route);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(type);
    expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="${file}"`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(1000);
    const head = Buffer.from(bytes.slice(0, 8)).toString("latin1");
    if (type === "image/png") expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    else expect(head.startsWith("%PDF-")).toBe(true);
  });
  it("serves the payer too", async () => {
    state.user = { id: "payer" };
    expect((await call(route)).status).toBe(200);
  });
  it("returns 404 for a signed in user who is not a participant", async () => {
    state.user = { id: "stranger" };
    const res = await call(route);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("returns 404 for a signed out visitor on an account payment", async () => {
    expect((await call(route)).status).toBe(404);
  });
  it("serves a guest payment to anyone holding the reference", async () => {
    state.receipt = receipt({ payer_user_id: null });
    expect((await call(route)).status).toBe(200);
  });
  it("returns 404 for an unknown or malformed reference", async () => {
    state.receipt = null;
    state.user = { id: "merchant" };
    expect((await call(route)).status).toBe(404);
    state.receipt = receipt();
    expect((await call(route, "not-a-reference")).status).toBe(404);
  });
  it("is rate limited per account or per hashed address, and answers 429 with no-store", async () => {
    state.user = { id: "merchant" };
    await call(route);
    expect(state.hits[0]).toContain("user:merchant");
    state.user = null;
    state.allow = false;
    const res = await call(route);
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(state.hits[1]).not.toContain("1.2.3.4");
  });
});

describe("receipt font", () => {
  const dir = path.join(process.cwd(), "src", "assets", "fonts");
  it.each(["Inter_400Regular.ttf", "Inter_700Bold.ttf"])("%s has the naira, euro and dollar signs and digits", (name) => {
    const font = new Uint8Array(readFileSync(path.join(dir, name)));
    for (const cp of [0x20a6, 0x20ac, 0x24, ...Array.from("0123456789", (c) => c.charCodeAt(0))]) expect(fontHasGlyph(font, cp), `U+${cp.toString(16)}`).toBe(true);
  });
  it("reports a missing glyph", () => {
    const font = new Uint8Array(readFileSync(path.join(dir, "Inter_400Regular.ttf")));
    expect(fontHasGlyph(font, 0x10ffff)).toBe(false);
  });
});

describe("zigzag edge", () => {
  it("starts flat on top and alternates teeth along the bottom", () => {
    const pts = zigzagPoints(100, 10, 10).split(" ");
    expect(pts.slice(0, 2)).toEqual(["0,0", "100,0"]);
    expect(pts.length).toBe(2 + 11);
    expect(new Set(pts.slice(2).map((p) => p.split(",")[1]))).toEqual(new Set(["0", "10"]));
  });
});
