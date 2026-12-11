import { describe, expect, it } from "vitest";
import { destinationHref, MAX_PAYLOAD_LENGTH, parseQrPayload, rejectMessage } from "@/lib/qr/parse";

const ORIGIN = "https://paydeck.example";
const REF = "inv_abcdefghijklmnopqrstuvwx";
const opts = { allowedOrigins: [ORIGIN] };
const scan = (v: unknown) => parseQrPayload(v, opts);

describe("parseQrPayload accepts", () => {
  it("an invoice link", () => {
    expect(scan(`${ORIGIN}/i/${REF}`)).toEqual({ ok: true, destination: { kind: "invoice", reference: REF, path: `/i/${REF}` } });
  });
  it("a personal link, normalised to lower case", () => {
    expect(scan(`${ORIGIN}/u/Alice_1`)).toEqual({ ok: true, destination: { kind: "personal", username: "alice_1", path: "/u/alice_1" } });
  });
  it("a trailing slash and surrounding whitespace", () => {
    expect(scan(`  ${ORIGIN}/i/${REF}/\n`).ok).toBe(true);
  });
  it("a second configured origin and an http localhost origin", () => {
    expect(parseQrPayload(`http://localhost:3000/u/bob`, { allowedOrigins: ["http://localhost:3000", ORIGIN] }).ok).toBe(true);
  });
  it("bare references and usernames only for manual entry", () => {
    expect(scan(REF)).toEqual({ ok: false, reason: "not_paydeck" });
    expect(scan("@alice")).toEqual({ ok: false, reason: "not_paydeck" });
    expect(parseQrPayload(REF, { ...opts, allowBare: true }).ok).toBe(true);
    expect(parseQrPayload("@Alice", { ...opts, allowBare: true })).toMatchObject({ ok: true, destination: { kind: "personal", username: "alice" } });
  });
});

describe("parseQrPayload rejects", () => {
  const corpus: Array<[string, unknown]> = [
    ["other origin", `https://evil.example/i/${REF}`],
    ["lookalike subdomain", `https://paydeck.example.evil.example/i/${REF}`],
    ["credentials in host", `https://paydeck.example@evil.example/i/${REF}`],
    ["credentials with allowed host", `https://user:pw@paydeck.example/i/${REF}`],
    ["http downgrade of an https origin", `http://paydeck.example/i/${REF}`],
    ["different port", `https://paydeck.example:8443/i/${REF}`],
    ["javascript scheme", "javascript:alert(1)"],
    ["data scheme", "data:text/html,<script>alert(1)</script>"],
    ["solana pay uri", "solana:9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin?amount=1"],
    ["intent uri", "intent://scan/#Intent;scheme=zxing;end"],
    ["bare wallet address", "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"],
    ["plain text", "hello"],
    ["protocol relative", `//paydeck.example/i/${REF}`],
    ["amount in query", `${ORIGIN}/i/${REF}?amount=1`],
    ["fragment", `${ORIGIN}/u/alice#x`],
    ["empty query marker", `${ORIGIN}/u/alice?`],
    ["unknown route", `${ORIGIN}/app/pay?to=alice`],
    ["extra segment", `${ORIGIN}/i/${REF}/extra`],
    ["short reference", `${ORIGIN}/i/inv_short`],
    ["reference with wrong prefix", `${ORIGIN}/i/pay_abcdefghijklmnopqrstuvwx`],
    ["percent escape in path", `${ORIGIN}/u/al%69ce`],
    ["encoded slash", `${ORIGIN}/i%2F${REF}`],
    ["backslash", `${ORIGIN}\\i\\${REF}`],
    ["dot segments", `${ORIGIN}/u/../i/${REF}`],
    ["cyrillic lookalike username", `${ORIGIN}/u/аlice`],
    ["unicode host", `https://paydeсk.example/i/${REF}`],
    ["zero width space", `${ORIGIN}/u/ali\u200bce`],
    ["right to left override", `${ORIGIN}/u/\u202ealice`],
    ["inner whitespace", `${ORIGIN}/u/ali ce`],
    ["newline inside", `${ORIGIN}/u/ali\nce`],
    ["null byte", `${ORIGIN}/u/ali\u0000ce`],
    ["reserved length username", `${ORIGIN}/u/ab`],
    ["empty", "   "],
    ["not a string", 42],
    ["null", null],
    ["object", { url: `${ORIGIN}/u/alice` }],
  ];
  it.each(corpus)("%s", (_name, value) => {
    expect(scan(value).ok).toBe(false);
  });
  it("oversize payloads", () => {
    expect(scan(`${ORIGIN}/u/${"a".repeat(MAX_PAYLOAD_LENGTH)}`)).toEqual({ ok: false, reason: "too_long" });
  });
  it("distinct reasons carry a message", () => {
    for (const r of ["empty", "too_long", "malformed", "not_paydeck", "unsupported"] as const) expect(rejectMessage(r).length).toBeGreaterThan(10);
    expect(scan("")).toEqual({ ok: false, reason: "empty" });
    expect(scan(`${ORIGIN}/i/${REF}?a=1`)).toEqual({ ok: false, reason: "unsupported" });
  });
  it("manual entry still rejects external URLs and other schemes", () => {
    for (const v of ["https://evil.example/u/alice", "javascript:alert(1)", "ftp://paydeck.example/u/alice"]) {
      expect(parseQrPayload(v, { ...opts, allowBare: true }).ok).toBe(false);
    }
  });
});

describe("payload values are never trusted", () => {
  it("returns only a reference or username, never an amount, recipient or status", () => {
    const r = scan(`${ORIGIN}/i/${REF}`);
    expect(r.ok && Object.keys(r.destination).sort()).toEqual(["kind", "path", "reference"]);
    const p = scan(`${ORIGIN}/u/alice`);
    expect(p.ok && Object.keys(p.destination).sort()).toEqual(["kind", "path", "username"]);
  });
});

describe("destinationHref", () => {
  const inv = { kind: "invoice", reference: REF, path: `/i/${REF}` } as const;
  const person = { kind: "personal", username: "alice", path: "/u/alice" } as const;
  it("sends invoices to the invoice page whether or not signed in", () => {
    expect(destinationHref(inv, true)).toBe(`/i/${REF}`);
    expect(destinationHref(inv, false)).toBe(`/i/${REF}`);
  });
  it("sends a signed in payer to the Pay screen", () => {
    expect(destinationHref(person, true)).toBe("/app/pay?to=alice");
  });
  it("sends a signed out payer to login with the destination preserved, never to a guest invoice", () => {
    const href = destinationHref(person, false);
    expect(href).toBe(`/login?next=${encodeURIComponent("/app/pay?to=alice")}`);
    expect(href).not.toContain("/i/");
  });
});
