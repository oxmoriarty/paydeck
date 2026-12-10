import { describe, expect, it } from "vitest";
import { redactFields } from "@/lib/log";

describe("redactFields", () => {
  it("replaces values whose keys suggest secrets, signatures or payloads", () => {
    const out = redactFields({ apiKey: "k", Authorization: "Bearer x", signature: "s", signedTransaction: "t", email: "a@b.c", password: "p", code: "23505" });
    expect(out).toEqual({ apiKey: "[redacted]", Authorization: "[redacted]", signature: "[redacted]", signedTransaction: "[redacted]", email: "[redacted]", password: "[redacted]", code: "23505" });
  });
  it("keeps primitives, truncates long strings, and flattens objects", () => {
    const out = redactFields({ n: 1, ok: true, none: null, big: 5n, long: "x".repeat(500), nested: { a: 1 }, skip: undefined });
    expect(out.n).toBe(1);
    expect(out.big).toBe("5");
    expect(String(out.long).length).toBeLessThan(210);
    expect(out.nested).toBe("[object]");
    expect("skip" in out).toBe(false);
  });
});
