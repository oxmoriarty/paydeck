import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { buildCsp, newNonce } from "@/lib/security/csp";

describe("buildCsp", () => {
  const prod = buildCsp({ nonce: "abc", supabaseUrl: "https://x.supabase.co", isDev: false });
  it("uses a nonce for scripts and no unsafe-inline or unsafe-eval for scripts in production", () => {
    const script = prod.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toBe("script-src 'self' 'nonce-abc' 'strict-dynamic'");
  });
  it("limits connections to the app, Supabase and its websocket", () => {
    expect(prod).toContain("connect-src 'self' https://x.supabase.co wss://x.supabase.co;");
  });
  it("blocks framing, plugins and foreign form posts, and upgrades insecure requests", () => {
    for (const d of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "upgrade-insecure-requests"]) expect(prod).toContain(d);
  });
  it("allows eval and websockets only in development", () => {
    const dev = buildCsp({ nonce: "abc", isDev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws:");
    expect(prod).not.toContain("unsafe-eval");
    expect(prod).not.toMatch(/\bws:/);
  });
  it("survives a missing Supabase URL", () => {
    expect(buildCsp({ nonce: "n", isDev: false })).toContain("connect-src 'self';");
  });
  it("allows camera stream playback without opening media to other origins", () => {
    expect(prod).toContain("media-src 'self' blob:;");
    expect(prod).not.toMatch(/worker-src|wasm-unsafe-eval/);
  });
  it("allows the camera for the app origin only", async () => {
    const rules = await nextConfig.headers!();
    const policy = rules[0].headers.find((h) => h.key === "Permissions-Policy")!.value;
    expect(policy).toContain("camera=(self)");
    expect(policy).toContain("microphone=()");
    expect(policy).toContain("geolocation=()");
  });
  it("creates a different nonce each time", () => {
    expect(newNonce()).not.toBe(newNonce());
  });
});
