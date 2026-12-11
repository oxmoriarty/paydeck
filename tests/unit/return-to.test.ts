import { beforeEach, describe, expect, it, vi } from "vitest";

const exchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ sessionClient: async () => ({ auth: { exchangeCodeForSession: exchange } }) }));

import { GET as callback } from "@/app/auth/callback/route";
import { isProtectedPath, loginUrlFor, parseReturnTo, safeReturnTo, signupUrlFor } from "@/lib/auth/return-to";

const INV = "inv_" + "a".repeat(24);
const PAY = "pay_" + "b".repeat(24);

describe("parseReturnTo accepts only allowlisted internal destinations", () => {
  it.each([
    ["/app", "/app"],
    ["/app/", null],
    ["/app/invoices", "/app/invoices"],
    ["/app/invoices/new", "/app/invoices/new"],
    ["/app/pay", "/app/pay"],
    ["/app/pay?to=alice_1", "/app/pay?to=alice_1"],
    [`/i/${INV}`, `/i/${INV}`],
    ["/u/alice_1", "/u/alice_1"],
    [`/receipt/${PAY}`, `/receipt/${PAY}`],
  ])("%s", (input, expected) => {
    expect(parseReturnTo(input)).toBe(expected);
  });

  it("keeps only allowlisted safe query keys and values", () => {
    expect(parseReturnTo("/app/pay?to=alice&utm=1&token=abc")).toBe("/app/pay?to=alice");
    expect(parseReturnTo("/app/pay?to=http://evil.example")).toBe("/app/pay");
    expect(parseReturnTo("/app/pay?to=a%20b")).toBe("/app/pay");
    expect(parseReturnTo("/app/pay?to=" + "a".repeat(65))).toBe("/app/pay");
    expect(parseReturnTo("/app/pay?to=a&to=b")).toBe("/app/pay?to=a");
    // No query survives on routes that take none, including anything that looks like a secret.
    expect(parseReturnTo(`/i/${INV}?access_token=secret&code=123`)).toBe(`/i/${INV}`);
    expect(parseReturnTo("/app/invoices?next=https://evil.example")).toBe("/app/invoices");
  });

  const corpus = [
    "",
    "app",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "/\\/evil.example",
    "https://evil.example",
    "http://evil.example/app",
    "javascript:alert(1)",
    "data:text/html,x",
    "/app@evil.example",
    "//app@evil.example",
    "/%2f%2fevil.example",
    "/%2F/evil.example",
    "/app/%2e%2e/login",
    "/app/%2e%2e%2fadmin",
    "/app/..",
    "/app/../login",
    "/app/./x",
    "/app//x",
    "/%5cevil.example",
    "/app%2Finvoices",
    "/app%00",
    "/app\n",
    "/app\r\nLocation: https://evil.example",
    "/app\t",
    "/ app",
    "/app#frag",
    "/app?x=1#frag",
    "/\u202eapp",
    "/app/\u0000x",
    "/login",
    "/signup",
    "/auth/callback?next=/app",
    "/api/payments/order",
    "/admin",
    "/admin/review",
    "/wallet/return?pd_flow=abc",
    "/i/short",
    "/i/inv_<script>",
    "/i/" + INV + "/extra",
    "/u/ab",
    "/u/Alice",
    "/u/alice/extra",
    "/u/a%2fb",
    "/receipt/nope",
    "/app/" + "a".repeat(65),
    "/" + "a".repeat(600),
    "/app?" + "a=b&".repeat(200),
  ];
  it.each(corpus.map((c) => [JSON.stringify(c).slice(0, 60), c]))("rejects %s", (_label, input) => {
    expect(parseReturnTo(input)).toBeNull();
    expect(safeReturnTo(input)).toBe("/app");
  });

  it("rejects non strings", () => {
    for (const v of [null, undefined, 5, {}, [], ["/app"], true]) expect(parseReturnTo(v)).toBeNull();
  });

  it("is idempotent and always yields an internal path", () => {
    for (const input of ["/app/pay?to=a&x=1", `/i/${INV}`, "/app"]) {
      const once = parseReturnTo(input)!;
      expect(parseReturnTo(once)).toBe(once);
      expect(once.startsWith("/") && !once.startsWith("//")).toBe(true);
    }
  });

  it("falls back to the given default", () => {
    expect(safeReturnTo("https://evil.example", "/signup")).toBe("/signup");
    expect(safeReturnTo(undefined)).toBe("/app");
  });
});

describe("login and signup destinations (proxy redirect logic)", () => {
  it("protects /app and everything under it, and nothing else", () => {
    expect(isProtectedPath("/app")).toBe(true);
    expect(isProtectedPath("/app/pay")).toBe(true);
    expect(isProtectedPath("/application")).toBe(false);
    for (const p of ["/", "/login", "/signup", `/i/${INV}`, "/u/alice", `/receipt/${PAY}`]) expect(isProtectedPath(p)).toBe(false);
  });

  it("the proxy keeps the validated destination and its safe query", () => {
    expect(loginUrlFor("/app/pay", "?to=alice")).toBe("/login?next=%2Fapp%2Fpay%3Fto%3Dalice");
    expect(loginUrlFor("/app/invoices", "")).toBe("/login?next=%2Fapp%2Finvoices");
    expect(loginUrlFor("/app/pay", "?to=alice&secret=1")).toBe("/login?next=%2Fapp%2Fpay%3Fto%3Dalice");
  });

  it("an invoice returns to that invoice, not the dashboard", () => {
    expect(loginUrlFor(`/i/${INV}`, "")).toBe(`/login?next=%2Fi%2F${INV}`);
    expect(signupUrlFor(`/i/${INV}`)).toBe(`/signup?next=%2Fi%2F${INV}`);
  });

  it("an invalid destination gives a bare login or signup URL", () => {
    expect(loginUrlFor("//evil.example", "")).toBe("/login");
    expect(loginUrlFor("/app/%2e%2e/x", "")).toBe("/login");
    expect(signupUrlFor("https://evil.example")).toBe("/signup");
  });
});

describe("auth callback redirect", () => {
  beforeEach(() => exchange.mockReset());
  const call = async (query: string) => {
    const res = await callback(new Request(`https://app.example/auth/callback?${query}`) as never);
    return res.headers.get("location");
  };

  it("sends a valid destination through signup, which continues once the account is complete", async () => {
    exchange.mockResolvedValue({ error: null });
    expect(await call(`code=c&next=${encodeURIComponent(`/i/${INV}`)}`)).toBe(`https://app.example/signup?next=%2Fi%2F${INV}`);
    expect(await call("code=c")).toBe("https://app.example/signup");
    expect(await call("code=c&next=%2Freset-password%2Fupdate")).toBe("https://app.example/reset-password/update");
  });

  it.each(["//evil.example", "https://evil.example", "/\\evil.example", "/%2f%2fevil.example", "/login", "/admin"])("ignores %s", async (next) => {
    exchange.mockResolvedValue({ error: null });
    const location = await call(`code=c&next=${encodeURIComponent(next)}`);
    expect(location).toBe("https://app.example/signup");
  });

  it("a failed exchange or missing code goes to the login error and never to the destination", async () => {
    exchange.mockResolvedValue({ error: new Error("bad") });
    expect(await call(`code=c&next=${encodeURIComponent(`/i/${INV}`)}`)).toBe("https://app.example/login?error=link");
    expect(await call(`next=${encodeURIComponent(`/i/${INV}`)}`)).toBe("https://app.example/login?error=link");
  });
});
